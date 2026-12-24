//! Una sola ventana de contactos, siempre.
//!
//! Abrir la agenda estando ya abierta levanta la ventana que hay en vez de
//! dejar otra al lado —otro backend de Rust con otro WebKit de ~150 MB y otra
//! copia de la misma libreta—. No es cosmético: el aviso de contactos nuevos
//! que muestra `vasak-accounts-sync` a través del almacén del sistema
//! (`tauri_plugin_vsk_store`) trae un botón «Abrir», y sin esto cada aviso
//! atendido dejaría una ventana más en el escritorio.
//!
//! La segunda invocación la atiende la clausura del plugin `single-instance`
//! (ver `lib.rs`), que corre **dentro del proceso vivo**: trae al frente la
//! ventana que hay con [`traer_al_frente`] y, si vino un `.vcf` por argumento
//! —el «abrir con» del gestor de archivos, que termina siendo `vasak-contacts
//! agenda.vcf`—, lo **rutea a esa misma ventana** con [`atender`] en lugar de
//! levantar un segundo backend. La ventana recibe las rutas y abre la vista
//! previa de importación por el camino que ya existe (`import::import_vcf`), el
//! mismo que usa el diálogo del frontend. El parseo de los argumentos —sacar las
//! opciones, resolver las rutas relativas, decodificar `file://`— es puro y vive
//! en [`crate::apertura`], aparte para poder probarlo; acá queda sólo el glue.
//!
//! ── Por qué va en su propio archivo ─────────────────────────────────────────
//!
//! El trabajo de verdad es glue del escritorio: traer la ventana al frente y un
//! pedido de D-Bus. Nada de eso corre en una prueba —hace falta un compositor y
//! un bus de sesión—, así que forzar una prueba de integración para subir la
//! cobertura sería frágil. En su lugar este módulo queda **excluido de la
//! cobertura** en el CI compartido (precedente Vasak-OS/.github#61, igual que
//! `vasak-gallery` y `vasak-monitor`), y lo que **sí** es probable —el armado
//! del mensaje de D-Bus— se separa en [`present_app_message`] y se prueba.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, Runtime};

/// La etiqueta de la única ventana, la que Tauri le pone a una declarada sin
/// `label`. Es la misma que nombra `ventana.rs` y `capabilities/default.json`.
const VENTANA: &str = "main";

/// El evento con el que la segunda invocación le pasa sus `.vcf` a la ventana
/// viva, para que abra la vista previa de importación.
const EVENTO_ABRIR: &str = "abrir-vcf";

/// Cómo nombra el compositor a esta ventana: el pedido al escritorio lo lleva
/// para que sepa a cuál traer al frente.
const APP_ID: &str = "vasak-contacts";

/// Trae al frente la ventana que ya existe.
///
/// Los tres pasos locales no son el mismo: la ventana puede estar **oculta**
/// (nace así, ver `ventana.rs`), **minimizada**, o simplemente detrás. Con
/// `show()` solo, una minimizada sigue minimizada. Cada uno va por separado y
/// ninguno frena al siguiente.
pub fn traer_al_frente<R: Runtime>(app: &AppHandle<R>) {
    let Some(ventana) = app.get_webview_window(VENTANA) else {
        // No hay ventana que traer. Pasa si se cerró; no hay nada que hacer, y
        // desde luego no abrir una nueva sin que nadie la haya pedido.
        return;
    };

    // `set_focus` se llama igual aunque en Wayland no alcance (ver
    // `pedir_al_frente`): en otros compositores sí funciona y no cuesta nada.
    let _ = ventana.unminimize();
    let _ = ventana.show();
    let _ = ventana.set_focus();

    // Lo que hace el trabajo de verdad en Wayland: el pedido al escritorio.
    tauri::async_runtime::spawn(pedir_al_frente());
}

/// Le pide al escritorio que traiga esta ventana al frente.
///
/// En Wayland una aplicación **no puede** traerse sola al frente: es a
/// propósito, para que ninguna te robe el foco. `set_focus()` termina en un
/// `present()` de GTK que el compositor ignora sin un token de activación, y una
/// segunda invocación lanzada desde una terminal no tiene ninguno que pasar.
///
/// El único que puede es el compositor, y de todo el escritorio el único que le
/// habla es vasak-desktop. Así que se le pide a él, por `PresentApp`. Es el mismo
/// mensaje que usan `vasak-settings` y `vasak-text`.
///
/// Va **sin esperar respuesta**: ese servicio no contesta ninguno de sus
/// métodos, y una llamada normal se quedaría colgada hasta que venciera el plazo
/// de D-Bus. Si el escritorio no está corriendo, no pasa nada: la ventana ya se
/// mostró, sólo que puede quedar detrás.
async fn pedir_al_frente() {
    let conexion = match zbus::Connection::session().await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[instancia-única] sin bus de sesión para pedir el frente: {e}");
            return;
        }
    };

    match present_app_message() {
        Ok(mensaje) => {
            if let Err(e) = conexion.send(&mensaje).await {
                eprintln!("[instancia-única] no se pudo pedir traer la ventana al frente: {e}");
            }
        }
        Err(e) => eprintln!("[instancia-única] no se pudo armar el pedido de traer al frente: {e}"),
    }
}

/// El pedido `PresentApp` al escritorio, sin mandarlo: separado para poder probar
/// que va sin esperar respuesta y sin arrancar el escritorio.
fn present_app_message() -> zbus::Result<zbus::message::Message> {
    zbus::message::Message::method_call("/org/vasak/os/Desktop", "PresentApp")
        .and_then(|b| b.destination("org.vasak.os.Desktop"))
        .and_then(|b| b.interface("org.vasak.os.Desktop"))
        .and_then(|b| b.with_flags(zbus::message::Flags::NoReplyExpected))
        // Y sin arrancar el escritorio si no está: abrir los contactos no tiene
        // por qué encenderlo. `NoReplyExpected` no evita esa activación, hace
        // falta decirlo aparte.
        .and_then(|b| b.with_flags(zbus::message::Flags::NoAutoStart))
        .and_then(|b| b.build(&(APP_ID,)))
}

/// Las rutas que llegaron de una segunda instancia y todavía no recogió nadie.
///
/// Existe por una carrera estrecha pero real: el aviso de la segunda instancia
/// se emite a la ventana, y un evento emitido **antes** de que el frontend
/// registre su `listen` no se entrega a nadie. Si alguien abre dos `.vcf`
/// seguidos desde el gestor de archivos, el segundo puede llegar mientras el
/// WebView todavía arranca, y esas rutas se perderían sin ningún aviso.
///
/// Así que además de emitirlas se guardan acá, y [`rutas_de_apertura`] las
/// entrega junto con las de la línea de órdenes del arranque. Que se entreguen
/// dos veces no molesta: la ventana no abre dos veces la misma vista previa.
#[derive(Default)]
pub struct RutasPendientes(Mutex<Vec<String>>);

impl RutasPendientes {
    pub fn agregar(&self, rutas: Vec<String>) {
        // Un `Mutex` envenenado no puede dejar la aplicación sin abrir archivos:
        // lo peor que hay adentro es una lista de rutas.
        if let Ok(mut guardadas) = self.0.lock() {
            guardadas.extend(rutas);
        }
    }

    fn recoger(&self) -> Vec<String> {
        self.0
            .lock()
            .map(|mut guardadas| std::mem::take(&mut *guardadas))
            .unwrap_or_default()
    }
}

/// Las rutas que hay para abrir: las de la línea de órdenes del arranque y las
/// que quedaron esperando de una segunda instancia.
///
/// Es lo que hace que `vasak-contacts agenda.vcf` —y el «abrir con» del gestor
/// de archivos, que termina siendo lo mismo— abra la vista previa de importación
/// en lugar de no hacer nada. Ver [`RutasPendientes`] para las que llegan de una
/// segunda instancia mientras esto todavía arranca.
#[tauri::command]
pub fn rutas_de_apertura(pendientes: tauri::State<'_, RutasPendientes>) -> Vec<String> {
    let mut rutas = crate::apertura::rutas_de(std::env::args().skip(1), &cwd_actual());
    rutas.extend(pendientes.recoger());
    rutas
}

/// El directorio de trabajo de **este** proceso, para resolver las rutas
/// relativas del arranque en frío. Si no se puede leer, el punto como último
/// recurso: una ruta relativa sin un directorio contra el que resolverla es lo
/// único que se pierde, y es un caso que no debería pasar.
fn cwd_actual() -> PathBuf {
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Atiende las rutas de una segunda invocación: las guarda y se las emite a la
/// ventana viva.
///
/// `argv` es la línea de órdenes del segundo proceso (con el ejecutable primero,
/// que se saltea) y `cwd` **su** directorio de trabajo —el del proceso que
/// reabre, no el de este—, con el que se resuelve una ruta relativa.
///
/// Se emite **y** se guarda a propósito. Un evento emitido antes de que el
/// frontend registre su `listen` no llega a nadie, y eso pasa si alguien abre dos
/// `.vcf` seguidos desde el gestor: el segundo entra mientras el WebView todavía
/// arranca. Guardadas, las recoge [`rutas_de_apertura`]. Ver [`RutasPendientes`].
pub fn atender<R: Runtime>(app: &AppHandle<R>, argv: &[String], cwd: &Path) {
    let rutas = crate::apertura::rutas_de(argv.iter().skip(1).cloned(), cwd);
    if rutas.is_empty() {
        return;
    }

    app.state::<RutasPendientes>().agregar(rutas.clone());

    if let Some(ventana) = app.get_webview_window(VENTANA) {
        let _ = ventana.emit(EVENTO_ABRIR, rutas);
    }
}

#[cfg(test)]
mod tests {
    use super::{present_app_message, RutasPendientes, APP_ID};
    use zbus::message::Flags;

    #[test]
    fn las_rutas_guardadas_se_entregan_una_sola_vez() {
        let pendientes = RutasPendientes::default();
        pendientes.agregar(vec!["/a.vcf".into()]);
        pendientes.agregar(vec!["/b.vcf".into(), "/c.vcf".into()]);

        assert_eq!(
            pendientes.recoger(),
            vec!["/a.vcf".to_string(), "/b.vcf".into(), "/c.vcf".into()]
        );
        assert!(pendientes.recoger().is_empty());
    }

    #[test]
    fn el_pedido_al_frente_va_al_escritorio_sin_respuesta_ni_arranque() {
        let mensaje = present_app_message().expect("el mensaje se arma sin bus de sesión");
        let cabecera = mensaje.header();

        assert_eq!(
            cabecera.destination().map(|d| d.as_str()),
            Some("org.vasak.os.Desktop")
        );
        assert_eq!(
            cabecera.interface().map(|i| i.as_str()),
            Some("org.vasak.os.Desktop")
        );
        assert_eq!(cabecera.member().map(|m| m.as_str()), Some("PresentApp"));
        assert_eq!(
            cabecera.path().map(|p| p.as_str()),
            Some("/org/vasak/os/Desktop")
        );

        let banderas = cabecera.primary().flags();
        assert!(
            banderas.contains(Flags::NoReplyExpected),
            "no debe esperar respuesta: el escritorio no contesta"
        );
        assert!(
            banderas.contains(Flags::NoAutoStart),
            "no debe arrancar el escritorio si no está corriendo"
        );

        let (id,): (String,) = mensaje
            .body()
            .deserialize()
            .expect("el cuerpo es una tupla de un String");
        assert_eq!(id, APP_ID);
        assert_eq!(id, "vasak-contacts");
    }
}
