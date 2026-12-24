//! Qué archivo abrir a partir de la línea de órdenes.
//!
//! Declararse capaz de abrir un `.vcf` —`MimeType=text/vcard` en la entrada del
//! menú— es prometer que el «abrir con» del gestor de archivos, que termina
//! siendo `vasak-contacts agenda.vcf`, abre esa agenda en vez de una ventana
//! vacía. Quien lanza el programa pasa la ruta como argumento, y esto es lo que
//! la entiende.
//!
//! Es puro y no toca nada de afuera —ni disco, ni tipos de Tauri—, que es lo que
//! permite probarlo: un argumento mal leído abre la ventana sin importar nada, o
//! peor, intenta leer una ruta que no es, y eso no falla a la vista. El glue que
//! guarda las rutas y se las emite a la ventana vive en
//! [`crate::instancia_unica`]; acá queda sólo la lectura del argumento. Juzgar
//! si el archivo existe y se puede leer no es cosa de acá: lo hace el importador
//! (`import::import_vcf`), que ya es defensivo con cualquier archivo.

use std::path::Path;
use std::path::PathBuf;

/// La ruta que nombra un argumento, o `None` si el argumento no es una ruta.
///
/// Tres formas entran:
///
/// - Una **opción** —lo que empieza con `-`— no es un archivo: se descarta. Son
///   las banderas del programa y, sobre todo, las que mete el motor (`--no-sandbox`
///   y compañía) al correr bajo `cargo tauri dev`; sin filtrarlas se intentaría
///   abrir una «agenda» llamada `--no-sandbox` en cada arranque de desarrollo.
/// - Un **URI `file://`** —lo que pasa el gestor de archivos— trae el esquema, un
///   host opcional y la ruta codificada por ciento. Se salta el host (hasta la
///   primera `/`), se decodifica el resto y queda la ruta: `file:///home/x/a%20b.vcf`
///   da `/home/x/a b.vcf`, y `file://localhost/home/x.vcf` da `/home/x/x.vcf`. Sin
///   `/` después del host no hay ruta, y se descarta. Un host que **no** es local
///   —ni vacío ni `localhost`— nombra otra máquina y también se descarta: no es
///   una ruta local y resolverla como tal abriría el archivo equivocado.
/// - Una **ruta a secas** se deja como está si es absoluta, y si es relativa se
///   resuelve contra `cwd` —el directorio de trabajo de quien lanzó el programa—,
///   porque `agenda.vcf` desde una terminal depende de dónde se lo llamó y la
///   ventana no comparte ese directorio. No se canonicaliza: da igual si el
///   archivo existe o no, eso lo juzga el importador.
pub fn ruta_de_arg(arg: &str, cwd: &Path) -> Option<String> {
    if arg.starts_with('-') {
        return None;
    }

    if let Some(resto) = arg.strip_prefix("file://") {
        // El host es opcional (`file:///…` no trae ninguno, `file://localhost/…`
        // sí): la ruta empieza en la primera `/`. Sin ninguna, no hay ruta.
        let inicio = resto.find('/')?;
        let host = &resto[..inicio];
        // Una autoridad que no es local —ni vacía ni `localhost`— nombra un
        // archivo en **otra máquina** (`file://servidor/tmp/card.vcf`). No es una
        // ruta del sistema de archivos local, y tomar sólo su parte de ruta
        // abriría el archivo equivocado si justo existe ese nombre acá. Como el
        // argumento es entrada no confiable y termina en el importador, se
        // descarta en vez de resolverlo. Se compara sin distinguir mayúsculas,
        // como manda el RFC 8089 para el host de un `file://`.
        if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
            return None;
        }
        return Some(percent_decode(&resto[inicio..]));
    }

    let camino = PathBuf::from(arg);
    if camino.is_absolute() {
        Some(arg.to_string())
    } else {
        Some(cwd.join(&camino).to_string_lossy().into_owned())
    }
}

/// Las rutas que nombran los argumentos, sin las que no lo son.
///
/// No se filtra por extensión: `contacts_from_vcf` ya es defensivo con cualquier
/// archivo, y rechazar acá por el nombre sólo escondería un «abrir con» que no
/// abrió nada.
pub fn rutas_de<I: IntoIterator<Item = String>>(args: I, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .filter_map(|arg| ruta_de_arg(&arg, cwd))
        .collect()
}

/// Deshace la codificación por ciento de una ruta `file://`.
///
/// Lo que se decodifica se junta como bytes y recién ahí se lee como UTF-8,
/// porque un carácter acentuado son dos secuencias `%XX` y leerlas de a una daría
/// dos mitades que no son nada. Un `%` suelto o una secuencia inválida se deja
/// tal cual en vez de descartarse: no puede ser motivo de perder la ruta entera.
///
/// A diferencia de un formulario web, acá el `+` es un `+` literal, no un espacio:
/// un archivo puede llamarse `lista+amigos.vcf` y traducirlo lo rompería.
fn percent_decode(texto: &str) -> String {
    let bytes = texto.as_bytes();
    let mut salida: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let alto = (bytes[i + 1] as char).to_digit(16);
            let bajo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(alto), Some(bajo)) = (alto, bajo) {
                salida.push((alto * 16 + bajo) as u8);
                i += 3;
                continue;
            }
        }
        salida.push(bytes[i]);
        i += 1;
    }

    String::from_utf8_lossy(&salida).into_owned()
}

#[cfg(test)]
mod tests {
    use super::{ruta_de_arg, rutas_de};
    use std::path::Path;

    fn cwd() -> &'static Path {
        Path::new("/home/ana/docs")
    }

    #[test]
    fn una_opcion_del_programa_o_del_motor_no_es_una_ruta() {
        assert_eq!(ruta_de_arg("--no-sandbox", cwd()), None);
        assert_eq!(ruta_de_arg("-x", cwd()), None);
    }

    #[test]
    fn una_ruta_absoluta_queda_igual() {
        assert_eq!(
            ruta_de_arg("/home/x/agenda.vcf", cwd()).as_deref(),
            Some("/home/x/agenda.vcf")
        );
    }

    #[test]
    fn una_ruta_relativa_se_resuelve_contra_el_directorio_dado() {
        assert_eq!(
            ruta_de_arg("agenda.vcf", cwd()).as_deref(),
            Some("/home/ana/docs/agenda.vcf")
        );
        assert_eq!(
            ruta_de_arg("sub/a.vcf", Path::new("/otro")).as_deref(),
            Some("/otro/sub/a.vcf")
        );
    }

    #[test]
    fn una_ruta_inexistente_se_resuelve_igual() {
        assert_eq!(
            ruta_de_arg("/no/existe/para-nada.vcf", cwd()).as_deref(),
            Some("/no/existe/para-nada.vcf")
        );
    }

    #[test]
    fn un_uri_file_sin_host_da_la_ruta() {
        assert_eq!(
            ruta_de_arg("file:///home/x/agenda.vcf", cwd()).as_deref(),
            Some("/home/x/agenda.vcf")
        );
    }

    #[test]
    fn un_uri_file_con_host_salta_el_host() {
        assert_eq!(
            ruta_de_arg("file://localhost/home/x.vcf", cwd()).as_deref(),
            Some("/home/x.vcf")
        );
    }

    #[test]
    fn un_uri_file_con_localhost_en_cualquier_caso_es_local() {
        for arg in ["file://LocalHost/home/x.vcf", "file://LOCALHOST/home/x.vcf"] {
            assert_eq!(
                ruta_de_arg(arg, cwd()).as_deref(),
                Some("/home/x.vcf"),
                "{arg} debía resolverse como ruta local"
            );
        }
    }

    #[test]
    fn un_uri_file_con_autoridad_remota_se_descarta() {
        // Nombra un archivo en otra máquina: resolver sólo la parte de ruta
        // abriría el archivo local equivocado.
        for arg in [
            "file://remote.example/tmp/card.vcf",
            "file://servidor/home/x.vcf",
            "file://localhost.example/tmp/card.vcf",
            "file://127.0.0.1/tmp/card.vcf",
        ] {
            assert_eq!(ruta_de_arg(arg, cwd()), None, "{arg} debía descartarse");
        }
    }

    #[test]
    fn rutas_de_descarta_los_uri_con_autoridad_remota() {
        let args = vec![
            "file://remote.example/tmp/card.vcf".to_string(),
            "file:///home/x/ok.vcf".to_string(),
        ];
        assert_eq!(rutas_de(args, cwd()), vec!["/home/x/ok.vcf".to_string()]);
    }

    #[test]
    fn un_uri_file_sin_barra_despues_del_host_no_tiene_ruta() {
        assert_eq!(ruta_de_arg("file://host-sin-barra", cwd()), None);
    }

    #[test]
    fn un_uri_file_decodifica_los_espacios() {
        assert_eq!(
            ruta_de_arg("file:///home/x/a%20b.vcf", cwd()).as_deref(),
            Some("/home/x/a b.vcf")
        );
    }

    #[test]
    fn un_uri_file_arma_el_acento_con_sus_dos_bytes() {
        assert_eq!(
            ruta_de_arg("file:///home/x/canci%C3%B3n.vcf", cwd()).as_deref(),
            Some("/home/x/canción.vcf")
        );
    }

    #[test]
    fn un_uri_file_decodifica_hex_en_minuscula() {
        assert_eq!(
            ruta_de_arg("file:///x/a%2fb%c3%b3.vcf", cwd()).as_deref(),
            Some("/x/a/bó.vcf")
        );
    }

    #[test]
    fn el_mas_de_un_uri_file_es_un_mas_literal() {
        assert_eq!(
            ruta_de_arg("file:///home/x/lista+amigos.vcf", cwd()).as_deref(),
            Some("/home/x/lista+amigos.vcf")
        );
    }

    #[test]
    fn un_porcentaje_suelto_o_invalido_se_deja_tal_cual() {
        assert_eq!(
            ruta_de_arg("file:///x/100%.vcf", cwd()).as_deref(),
            Some("/x/100%.vcf")
        );
        assert_eq!(
            ruta_de_arg("file:///x/a%zzb.vcf", cwd()).as_deref(),
            Some("/x/a%zzb.vcf")
        );
        assert_eq!(
            ruta_de_arg("file:///x/a%4", cwd()).as_deref(),
            Some("/x/a%4")
        );
    }

    #[test]
    fn una_secuencia_al_final_de_la_ruta_se_decodifica() {
        assert_eq!(
            ruta_de_arg("file:///x/a%41", cwd()).as_deref(),
            Some("/x/aA")
        );
    }

    #[test]
    fn las_rutas_de_descartan_lo_que_no_es_ruta_y_no_filtran_por_extension() {
        let args = vec![
            "--no-sandbox".to_string(),
            "agenda.vcf".to_string(),
            "file:///x/b%20c.vcf".to_string(),
            "notas.txt".to_string(),
            "file://sin-barra".to_string(),
        ];
        assert_eq!(
            rutas_de(args, cwd()),
            vec![
                "/home/ana/docs/agenda.vcf".to_string(),
                "/x/b c.vcf".to_string(),
                "/home/ana/docs/notas.txt".to_string(),
            ]
        );
    }

    #[test]
    fn sin_argumentos_no_hay_rutas() {
        assert!(rutas_de(Vec::<String>::new(), cwd()).is_empty());
    }

    #[test]
    fn la_plantilla_del_empaquetador_declara_el_vcf_y_pasa_el_argumento() {
        let plantilla = include_str!("../vasak-contacts.desktop.hbs");
        assert!(
            plantilla.contains("\nExec={{exec}} %u\n"),
            "sin `%u` el «abrir con» no le pasa el archivo"
        );
        assert!(
            plantilla.contains("\nMimeType=text/vcard"),
            "sin `MimeType` el gestor de archivos no ofrece abrir un .vcf con contactos"
        );
    }
}
