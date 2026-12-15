//! Importar contactos de un archivo `.vcf` a una libreta.
//!
//! ── De dónde viene esto ─────────────────────────────────────────────────────
//!
//! El archivo lo eligió la persona, pero **lo escribió cualquiera**: lo exportó
//! un teléfono viejo, lo mandó un conocido, lo bajó de un servicio. No es
//! contenido de confianza por venir de un archivo, igual que una tarjeta del
//! almacén no lo es por estar en la libreta (ver el encabezado de [`crate::vcard`]).
//!
//! Por eso acá sólo se **leen** las tarjetas —con los topes de abajo— y se
//! entregan a la ventana como [`Contact`] ya interpretados; el parseo ya es
//! defensivo (topes por tarjeta, sin `unsafe`, una tarjeta rota no tumba a las
//! demás). Esto agrega lo que al parser le faltaba: un tope del **archivo
//! entero**, para que un `.vcf` de cien mil tarjetas no deje la ventana colgada
//! al leerlo ni al dibujar la vista previa.
//!
//! ── Qué se escribe, y qué no ────────────────────────────────────────────────
//!
//! Importar **no escribe acá**: la ventana muestra la vista previa, la persona
//! elige la libreta y qué tarjetas entran, y recién entonces se escribe por el
//! camino de #2 (`save_contact` → `put_contact`), el mismo que crea un contacto
//! a mano. Ese camino acepta sólo nombre, organización, nota, correos,
//! teléfonos, direcciones y relaciones: lo demás de una tarjeta —foto,
//! cumpleaños, webs, categorías, apodo, cargo— no tiene por dónde entrar al
//! almacén todavía, así que no se importa. Es la misma escritura conservadora
//! que el formulario (ver `tools/contact-patch.ts`): se importa lo que el
//! almacén sabe guardar, no se inventa un segundo camino de escritura.

use crate::vcard::{self, lines::bytes_to_text, Contact};

/// El tope de tamaño del archivo, en bytes.
///
/// Un `.vcf` es texto; una agenda personal enorme, con fotos adentro, entra
/// cómoda en mucho menos. Dieciséis mebibytes es generoso para decenas de miles
/// de tarjetas de texto y a la vez acota la memoria: el archivo se lee entero
/// para separarlo en tarjetas, así que su tamaño es cuánta memoria pide la
/// importación. Lo que lo pasa se rechaza **antes** de leerlo (por el tamaño que
/// declara el sistema de archivos), no después de cargarlo.
pub const MAX_IMPORT_BYTES: u64 = 16 * 1024 * 1024;

/// El tope de cantidad de tarjetas de un archivo.
///
/// Diez mil ya es una agenda personal muy grande. Más que eso no es una vista
/// previa que alguien pueda revisar —la pantalla de confirmación sería
/// inmanejable— y escribirlas una por una por el bus del almacén colgaría la
/// ventana. Un archivo con más se rechaza limpio, con su marca, en vez de
/// intentar y trabarse.
pub const MAX_IMPORT_CARDS: usize = 10_000;

/// El archivo pasa [`MAX_IMPORT_BYTES`]. Marca estable para la ventana, que la
/// traduce (como `export-no-contacts` del lado de exportar).
pub const IMPORT_FILE_TOO_LARGE: &str = "import-file-too-large";

/// El archivo pasa [`MAX_IMPORT_CARDS`]. Marca estable para la ventana.
pub const IMPORT_TOO_MANY: &str = "import-too-many";

/// El archivo no trae ninguna tarjeta que se pueda leer —vacío, sin
/// `BEGIN:VCARD`, o todas rotas—. Marca estable para la ventana.
pub const IMPORT_NO_CARDS: &str = "import-no-cards";

/// Las tarjetas de un `.vcf` ya interpretadas, o una marca de por qué no.
///
/// Función pura: no toca el disco, para poder probarla con los bytes a mano.
/// El `url` de cada contacto queda vacío (no viene de ninguna libreta: la pone
/// la ventana al elegir el destino), y los campos que sólo tienen sentido dentro
/// del almacén —`store_id`, `etag`, `address_book_id`— también. Lo que importa
/// para la vista previa y para escribir —`uid`, nombre, correos, teléfonos,
/// direcciones, relaciones— sí viene completo.
///
/// Los topes se miran en orden: primero el tamaño del archivo —así un `.vcf`
/// gigante ni se separa en tarjetas—, después la cantidad de tarjetas —antes de
/// interpretar ninguna, que es lo caro—. Sólo entonces se parsea.
pub fn contacts_from_vcf(bytes: &[u8]) -> Result<Vec<Contact>, String> {
    if bytes.len() as u64 > MAX_IMPORT_BYTES {
        return Err(IMPORT_FILE_TOO_LARGE.to_string());
    }

    // El archivo lo escribió cualquiera: puede no ser UTF-8. Un `.vcf` 4.0 es
    // UTF-8, pero una 2.1 exportada hace quince años puede venir en Windows-1252
    // con los acentos crudos. `bytes_to_text(_, None)` prueba UTF-8 y cae a
    // Windows-1252, y de paso saca el BOM que a veces antepone Windows.
    let text = bytes_to_text(bytes, None);

    let cards = vcard::split_cards(&text);
    if cards.len() > MAX_IMPORT_CARDS {
        return Err(IMPORT_TOO_MANY.to_string());
    }

    // Una tarjeta que no se entiende se saltea, no corta el archivo: igual que el
    // parseo y que exportar, una tarjeta rota no debe impedir importar las otras.
    // El `url` queda vacío: lo pone la ventana cuando elige la libreta.
    let contacts: Vec<Contact> = cards
        .iter()
        .filter_map(|card| vcard::contact_from(card, ""))
        .collect();

    if contacts.is_empty() {
        return Err(IMPORT_NO_CARDS.to_string());
    }

    Ok(contacts)
}

/// Lee el `.vcf` que **eligió la persona** en el diálogo del sistema y devuelve
/// sus tarjetas interpretadas, para la vista previa. No escribe nada: la
/// escritura la decide la ventana después, con `save_contact`.
///
/// El tamaño se mira **antes** de leer, con lo que declara el sistema de
/// archivos, para no cargar en memoria un archivo enorme sólo para rechazarlo.
/// La lectura va en un hilo aparte —como exportar— porque el archivo puede estar
/// en un disco lento o de red y Tauri corre los comandos síncronos en el hilo
/// de la ventana.
#[tauri::command]
pub async fn import_vcf(ruta: String) -> Result<Vec<Contact>, String> {
    tauri::async_runtime::spawn_blocking(move || read_vcf_file(&ruta))
        .await
        .map_err(|e| format!("no se pudo leer el archivo: {e}"))?
}

/// El trabajo en disco de [`import_vcf`], aparte para probarlo sin runtime async.
fn read_vcf_file(ruta: &str) -> Result<Vec<Contact>, String> {
    // El tamaño primero, con el metadato: así un archivo gigante se rechaza sin
    // leerlo. `std::fs::read` lo volvería a cargar entero antes de que ningún
    // tope pudiera mirarlo.
    let metadata =
        std::fs::metadata(ruta).map_err(|e| format!("no se pudo abrir el archivo: {e}"))?;
    if metadata.len() > MAX_IMPORT_BYTES {
        return Err(IMPORT_FILE_TOO_LARGE.to_string());
    }
    let bytes = std::fs::read(ruta).map_err(|e| format!("no se pudo leer el archivo: {e}"))?;
    contacts_from_vcf(&bytes)
}

/// El texto de un CSV decodificado a UTF-8, con el mismo criterio defensivo que
/// el `.vcf`: UTF-8 con caída a Windows-1252 y sin BOM. Pura, para probar sin
/// disco.
///
/// El CSV lo escribió una planilla, y las planillas no se ponen de acuerdo: Excel
/// en Windows lo guarda con BOM y a veces en Windows-1252, no en UTF-8. Decodificar
/// mal no rompe el formato —las comas y los saltos son ASCII— pero sí los acentos:
/// un contacto «José» quedaría «JosÃ©» o «Jos?». `bytes_to_text(_, None)` prueba
/// UTF-8, cae a Windows-1252 y saca el BOM, que es lo que hace falta. El mapeo de
/// columnas a campos lo hace la ventana sobre este texto (`tools/csv-import.ts`).
pub fn decode_csv(bytes: &[u8]) -> String {
    bytes_to_text(bytes, None)
}

/// Lee el CSV que **eligió la persona** en el diálogo del sistema y devuelve su
/// texto ya decodificado, para que la ventana lo parsee y mapee. No escribe nada.
///
/// El tamaño se mira **antes** de leer, con el metadato, y con el mismo tope que
/// el `.vcf` ([`MAX_IMPORT_BYTES`]): un CSV también se lee entero. La lectura va
/// en un hilo aparte porque el archivo puede estar en un disco lento o de red.
#[tauri::command]
pub async fn read_csv(ruta: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_csv_file(&ruta))
        .await
        .map_err(|e| format!("no se pudo leer el archivo: {e}"))?
}

/// El trabajo en disco de [`read_csv`], aparte para probarlo sin runtime async.
fn read_csv_file(ruta: &str) -> Result<String, String> {
    let metadata =
        std::fs::metadata(ruta).map_err(|e| format!("no se pudo abrir el archivo: {e}"))?;
    if metadata.len() > MAX_IMPORT_BYTES {
        return Err(IMPORT_FILE_TOO_LARGE.to_string());
    }
    let bytes = std::fs::read(ruta).map_err(|e| format!("no se pudo leer el archivo: {e}"))?;
    // Si el archivo creció entre el metadato y la lectura, manda el tamaño real:
    // se rechaza igual que el `.vcf`, que lo vuelve a mirar en `contacts_from_vcf`.
    if bytes.len() as u64 > MAX_IMPORT_BYTES {
        return Err(IMPORT_FILE_TOO_LARGE.to_string());
    }
    Ok(decode_csv(&bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TARJETA_MINIMA: &str = "BEGIN:VCARD\r\nFN:x\r\nEND:VCARD\r\n";

    fn tarjeta(uid: &str, nombre: &str, correo: &str) -> String {
        format!(
            "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:{uid}\r\nFN:{nombre}\r\nEMAIL:{correo}\r\nEND:VCARD\r\n"
        )
    }

    #[test]
    fn un_archivo_con_varias_tarjetas_las_devuelve_todas_en_orden() {
        let archivo = [
            tarjeta("uid-1", "Ana Pérez", "ana@ejemplo.com"),
            tarjeta("uid-2", "Bruno", "bruno@ejemplo.com"),
            tarjeta("uid-3", "Carla", "carla@ejemplo.com"),
        ]
        .concat();

        let contactos = contacts_from_vcf(archivo.as_bytes()).expect("debería leerse");

        assert_eq!(contactos.len(), 3);
        let uids: Vec<&str> = contactos.iter().map(|c| c.uid.as_str()).collect();
        assert_eq!(uids, ["uid-1", "uid-2", "uid-3"]);
        let nombres: Vec<&str> = contactos.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(nombres, ["Ana Pérez", "Bruno", "Carla"]);
        assert_eq!(contactos[0].emails[0].value, "ana@ejemplo.com");
        assert_eq!(contactos[2].emails[0].value, "carla@ejemplo.com");
    }

    #[test]
    fn lo_importado_no_trae_nada_que_sea_del_almacen() {
        let archivo = tarjeta("uid-1", "Ana", "ana@ejemplo.com");

        let contactos = contacts_from_vcf(archivo.as_bytes()).unwrap();

        assert_eq!(contactos[0].url, "");
        assert_eq!(contactos[0].store_id, "");
        assert_eq!(contactos[0].etag, "");
        assert_eq!(contactos[0].address_book_id, "");
    }

    #[test]
    fn un_archivo_mas_grande_que_el_tope_se_rechaza_por_tamano() {
        let enorme = vec![b'x'; MAX_IMPORT_BYTES as usize + 1];

        assert_eq!(
            contacts_from_vcf(&enorme),
            Err(IMPORT_FILE_TOO_LARGE.to_string())
        );
    }

    #[test]
    fn el_tope_de_tamano_se_mira_antes_que_cualquier_otra_cosa() {
        // Aunque lo que sobra fueran tarjetas válidas de sobra, gana el tamaño:
        // ni se separan en tarjetas.
        let mut enorme = TARJETA_MINIMA.as_bytes().to_vec();
        enorme.resize(MAX_IMPORT_BYTES as usize + 1, b' ');

        assert_eq!(
            contacts_from_vcf(&enorme),
            Err(IMPORT_FILE_TOO_LARGE.to_string())
        );
    }

    #[test]
    fn un_archivo_justo_en_el_tope_de_tamano_no_se_rechaza_por_tamano() {
        let mut justo = tarjeta("uid-1", "Ana", "ana@ejemplo.com").into_bytes();
        justo.resize(MAX_IMPORT_BYTES as usize, b' ');

        let contactos = contacts_from_vcf(&justo).expect("el tope es exclusivo");

        assert_eq!(contactos.len(), 1);
        assert_eq!(contactos[0].name, "Ana");
    }

    #[test]
    fn mas_tarjetas_que_el_tope_se_rechaza_por_cantidad() {
        let archivo = TARJETA_MINIMA.repeat(MAX_IMPORT_CARDS + 1);
        assert!((archivo.len() as u64) < MAX_IMPORT_BYTES);

        assert_eq!(
            contacts_from_vcf(archivo.as_bytes()),
            Err(IMPORT_TOO_MANY.to_string())
        );
    }

    #[test]
    fn justo_el_tope_de_tarjetas_no_se_rechaza() {
        let archivo = TARJETA_MINIMA.repeat(MAX_IMPORT_CARDS);

        let contactos = contacts_from_vcf(archivo.as_bytes()).expect("diez mil entran");

        assert_eq!(contactos.len(), MAX_IMPORT_CARDS);
    }

    #[test]
    fn una_tarjeta_sin_end_no_tumba_ni_pierde_a_las_demas() {
        let archivo = format!(
            "{}BEGIN:VCARD\r\nFN:Rota\r\nEMAIL:rota@ejemplo.com\r\n{}",
            tarjeta("uid-1", "Antes", "antes@ejemplo.com"),
            tarjeta("uid-2", "Despues", "despues@ejemplo.com"),
        );

        let contactos = contacts_from_vcf(archivo.as_bytes()).expect("no debería fallar");

        let nombres: Vec<&str> = contactos.iter().map(|c| c.name.as_str()).collect();
        assert!(
            nombres.contains(&"Antes"),
            "perdió la anterior: {nombres:?}"
        );
        assert!(
            nombres.contains(&"Despues"),
            "perdió la posterior: {nombres:?}"
        );
    }

    #[test]
    fn una_propiedad_enorme_no_tumba_y_las_otras_tarjetas_se_leen() {
        let enorme = "A".repeat(2 * 1024 * 1024);
        let archivo = format!(
            "BEGIN:VCARD\r\nFN:Pesada\r\nNOTE:{enorme}\r\nEND:VCARD\r\n{}",
            tarjeta("uid-2", "Buena", "buena@ejemplo.com"),
        );

        let contactos = contacts_from_vcf(archivo.as_bytes()).expect("no debería fallar");

        let buena = contactos
            .iter()
            .find(|c| c.uid == "uid-2")
            .expect("la buena se lee");
        assert_eq!(buena.name, "Buena");
        assert_eq!(buena.emails[0].value, "buena@ejemplo.com");
    }

    #[test]
    fn los_saltos_de_linea_raros_no_impiden_leer_la_tarjeta() {
        // Sólo LF, CRLF y una línea plegada, todo mezclado.
        let archivo =
            "BEGIN:VCARD\nUID:uid-1\r\nFN:Ana\n Maria\r\nEMAIL:ana@ejemplo.com\nEND:VCARD\n";

        let contactos = contacts_from_vcf(archivo.as_bytes()).expect("debería leerse");

        assert_eq!(contactos.len(), 1);
        assert_eq!(contactos[0].uid, "uid-1");
        assert_eq!(contactos[0].name, "AnaMaria");
    }

    #[test]
    fn basura_binaria_entre_tarjetas_no_pierde_las_buenas() {
        let mut archivo = tarjeta("uid-1", "Uno", "uno@ejemplo.com").into_bytes();
        archivo.extend_from_slice(&[0x00, 0xFF, 0xFE, 0x80, b'\r', b'\n']);
        archivo.extend_from_slice(tarjeta("uid-2", "Dos", "dos@ejemplo.com").as_bytes());

        let contactos = contacts_from_vcf(&archivo).expect("no debería fallar");

        let uids: Vec<&str> = contactos.iter().map(|c| c.uid.as_str()).collect();
        assert_eq!(uids, ["uid-1", "uid-2"]);
    }

    #[test]
    fn un_archivo_vacio_no_trae_tarjetas() {
        assert_eq!(contacts_from_vcf(b""), Err(IMPORT_NO_CARDS.to_string()));
    }

    #[test]
    fn un_archivo_sin_ningun_begin_vcard_no_trae_tarjetas() {
        let texto = b"esto no es una agenda\r\nFN:Ana\r\nEMAIL:ana@ejemplo.com\r\n";

        assert_eq!(contacts_from_vcf(texto), Err(IMPORT_NO_CARDS.to_string()));
    }

    #[test]
    fn una_tarjeta_cortada_al_final_del_archivo_se_recupera() {
        // Un archivo truncado no pierde lo que alcanzó a decir la última tarjeta.
        let contactos = contacts_from_vcf(b"BEGIN:VCARD\r\nFN:Ana\r\n").expect("se recupera");

        assert_eq!(contactos.len(), 1);
        assert_eq!(contactos[0].name, "Ana");
    }

    #[test]
    fn un_end_sin_begin_no_trae_tarjetas() {
        assert_eq!(
            contacts_from_vcf(b"FN:Ana\r\nEND:VCARD\r\n"),
            Err(IMPORT_NO_CARDS.to_string())
        );
    }

    #[test]
    fn un_nombre_con_acento_en_windows_1252_se_decodifica_bien() {
        // «José» con la «é» como el byte crudo 0xE9: no es UTF-8 válido.
        let mut archivo = b"BEGIN:VCARD\r\nVERSION:2.1\r\nUID:uid-1\r\nFN:Jos".to_vec();
        archivo.push(0xE9);
        archivo.extend_from_slice(b"\r\nEND:VCARD\r\n");
        assert!(std::str::from_utf8(&archivo).is_err());

        let contactos = contacts_from_vcf(&archivo).expect("debería leerse");

        assert_eq!(contactos[0].name, "José");
    }

    #[test]
    fn un_archivo_utf8_con_bom_no_deja_el_bom_pegado_al_primer_campo() {
        let mut archivo = vec![0xEF, 0xBB, 0xBF];
        archivo.extend_from_slice(tarjeta("uid-1", "Ñandú", "nandu@ejemplo.com").as_bytes());

        let contactos = contacts_from_vcf(&archivo).expect("el BOM no debe impedir leerlo");

        assert_eq!(contactos.len(), 1);
        assert_eq!(contactos[0].name, "Ñandú");
        assert_eq!(contactos[0].uid, "uid-1");
        assert!(!contactos[0].name.contains('\u{FEFF}'));
    }

    #[test]
    fn un_nombre_utf8_valido_no_se_confunde_con_windows_1252() {
        let contactos =
            contacts_from_vcf(tarjeta("uid-1", "José", "j@ejemplo.com").as_bytes()).unwrap();

        assert_eq!(contactos[0].name, "José");
    }

    #[test]
    fn read_vcf_file_lee_el_archivo_y_rechaza_el_que_no_existe() {
        let dir = std::env::temp_dir().join(format!("vasak-import-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let ruta = dir.join("agenda.vcf");
        std::fs::write(&ruta, tarjeta("uid-1", "Ana", "ana@ejemplo.com")).unwrap();

        let contactos = read_vcf_file(ruta.to_str().unwrap()).expect("debería leerse");
        assert_eq!(contactos[0].name, "Ana");

        let inexistente = dir.join("no-esta.vcf");
        assert!(read_vcf_file(inexistente.to_str().unwrap()).is_err());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn decode_csv_con_utf8_valido_lo_devuelve_igual() {
        let texto = "nombre,nota\nJosé,Ñandú — ok\n";

        assert_eq!(decode_csv(texto.as_bytes()), texto);
    }

    #[test]
    fn decode_csv_con_una_e_cruda_en_windows_1252_la_decodifica() {
        let mut bytes = b"nombre\nJos".to_vec();
        bytes.push(0xE9);
        bytes.push(b'\n');
        assert!(std::str::from_utf8(&bytes).is_err());

        assert_eq!(decode_csv(&bytes), "nombre\nJosé\n");
    }

    #[test]
    fn decode_csv_con_bom_no_deja_el_bom_pegado_a_la_primera_celda() {
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(b"Name,E-mail 1 - Value\n");

        let texto = decode_csv(&bytes);

        assert!(texto.starts_with("Name,"));
        assert!(!texto.contains('\u{FEFF}'));
    }

    #[test]
    fn read_csv_file_lee_el_archivo_y_rechaza_el_que_no_existe() {
        let dir = std::env::temp_dir().join(format!("vasak-import-csv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let ruta = dir.join("agenda.csv");
        std::fs::write(&ruta, "Name,Notes\nJosé,\"a,b\"\n").unwrap();

        let texto = read_csv_file(ruta.to_str().unwrap()).expect("debería leerse");
        assert_eq!(texto, "Name,Notes\nJosé,\"a,b\"\n");

        let inexistente = dir.join("no-esta.csv");
        assert!(read_csv_file(inexistente.to_str().unwrap()).is_err());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn read_csv_file_acepta_el_archivo_justo_en_el_tope_y_rechaza_uno_byte_mas() {
        let dir =
            std::env::temp_dir().join(format!("vasak-import-csv-tope-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let mut justo = b"Name\n".to_vec();
        justo.resize(MAX_IMPORT_BYTES as usize, b'a');
        let ruta_justo = dir.join("justo.csv");
        std::fs::write(&ruta_justo, &justo).unwrap();
        assert!(read_csv_file(ruta_justo.to_str().unwrap()).is_ok());

        let mut pasado = justo.clone();
        pasado.push(b'a');
        let ruta_pasado = dir.join("pasado.csv");
        std::fs::write(&ruta_pasado, &pasado).unwrap();
        assert_eq!(
            read_csv_file(ruta_pasado.to_str().unwrap()),
            Err(IMPORT_FILE_TOO_LARGE.to_string())
        );

        std::fs::remove_dir_all(&dir).ok();
    }
}
