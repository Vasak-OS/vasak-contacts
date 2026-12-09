//! Leer una vCard de un código QR: de una imagen que la persona elige o de un
//! cuadro de la cámara.
//!
//! Todo local y todo acá adentro. La imagen llega como bytes desde la ventana
//! —un archivo elegido, o un cuadro que la ventana sacó de la cámara— y no sale
//! nada de la máquina: se decodifica con `image` (Rust puro), se busca el código
//! con `rqrr` (Rust puro) y lo que trae se interpreta con el mismo parser de
//! vCard que el resto de la libreta (`vcard`), que ya trata su entrada como lo
//! que es —texto que escribió cualquiera, con topes y sin `unsafe`—. Una imagen
//! cualquiera es entrada no confiable: por eso el parseo vive en Rust y no en la
//! ventana.
//!
//! Los errores vuelven como marcas que la ventana traduce (mismo criterio que
//! `qr.rs` y `commands::STORE_PERMISSION_DENIED`): el idioma de la ventana es el
//! de la sesión, el de este programa el de su compilación.

use crate::vcard::{contact_from, split_cards, Contact};

/// Los bytes no son una imagen que se pueda decodificar.
pub(crate) const SCAN_BAD_IMAGE: &str = "scan-bad-image";
/// La imagen no tenía ningún código QR legible.
pub(crate) const SCAN_NO_CODE: &str = "scan-no-code";
/// Había un código, pero lo que trae no es una tarjeta de contacto.
pub(crate) const SCAN_NOT_A_CARD: &str = "scan-not-a-card";

/// Tope de la imagen que entra. Un cuadro de cámara o una foto de un QR entran
/// de sobra; esto corta una imagen enorme antes de gastar en decodificarla.
const MAX_IMAGE_BYTES: usize = 12 * 1024 * 1024;

/// Decodifica la imagen, busca el primer código QR que sea una vCard y arma el
/// contacto. Devuelve una marca cuando no hay imagen, no hay código, o el código
/// no era una tarjeta.
fn scan_contact(bytes: &[u8]) -> Result<Contact, String> {
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return Err(SCAN_BAD_IMAGE.into());
    }
    // El tope de bytes no acota los píxeles: un PNG de relleno uniforme comprime
    // tanto que, en 12 MiB, declara dimensiones enormes y fuerza cientos de MiB
    // de asignación al decodificar. Se acota el ancho y el alto —una foto de un
    // QR no se acerca a 8192— para rechazar esa bomba al leer la cabecera, antes
    // de asignar nada (defensa en profundidad sobre el tope por omisión de
    // `image`, que ya corta en 512 MiB pero recién al reservar el buffer).
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| SCAN_BAD_IMAGE.to_string())?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| SCAN_BAD_IMAGE.to_string())?;
    let mut prepared = rqrr::PreparedImage::prepare(image.to_luma8());

    let mut decodificado_algo = false;
    for grid in prepared.detect_grids() {
        // Una cuadrícula que no decodifica es ruido que parecía un código: se
        // sigue con las demás en vez de cortar.
        let Ok((_meta, text)) = grid.decode() else {
            continue;
        };
        decodificado_algo = true;
        // El contenido puede traer varias tarjetas pegadas; la primera que sea
        // una vCard de verdad es la que se importa.
        for card in split_cards(&text) {
            if let Some(contact) = contact_from(&card, "") {
                return Ok(contact);
            }
        }
    }

    // Se decodificó un código pero no era una tarjeta, o no se decodificó
    // ninguno. Para la persona son dos mensajes distintos: «esto no es un
    // contacto» vs. «acercá más el código».
    Err(if decodificado_algo {
        SCAN_NOT_A_CARD
    } else {
        SCAN_NO_CODE
    }
    .into())
}

/// Lee la vCard de un código QR en una imagen (bytes PNG o JPEG). La ventana le
/// pasa un archivo que la persona eligió o un cuadro de la cámara; devuelve el
/// contacto para que la persona lo revise antes de guardarlo —nunca lo guarda
/// sola— o una marca si no se pudo leer.
///
/// `async`: decodificar la imagen y buscar el QR es pesado y la cámara lo llama
/// en cada cuadro; que Tauri lo corra fuera del hilo principal para no trabar la
/// ventana. El cuerpo sigue siendo sincrónico.
#[tauri::command(async)]
pub fn scan_vcard_qr(bytes: Vec<u8>) -> Result<Contact, String> {
    scan_contact(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Luma};
    use qrcode::QrCode;
    use std::io::Cursor;

    fn png(img: &image::GrayImage) -> Vec<u8> {
        let mut out = Vec::new();
        img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .unwrap();
        out
    }

    /// Un PNG con el QR de `text`, con zona de silencio y módulos grandes. El
    /// dibujo se hace a mano: `qrcode` va sin su rasterizador (sólo `svg`).
    fn qr_png(text: &str) -> Vec<u8> {
        const SCALE: u32 = 8;
        const QUIET: u32 = 4;
        let code = QrCode::new(text.as_bytes()).unwrap();
        let width = code.width() as u32;
        let side = (width + 2 * QUIET) * SCALE;
        let colors = code.to_colors();
        let img = image::GrayImage::from_fn(side, side, |x, y| {
            let (mx, my) = (x / SCALE, y / SCALE);
            let inside = mx >= QUIET && my >= QUIET && mx < QUIET + width && my < QUIET + width;
            let dark = inside
                && colors[((my - QUIET) * width + (mx - QUIET)) as usize] == qrcode::Color::Dark;
            Luma([if dark { 0u8 } else { 255u8 }])
        });
        png(&img)
    }

    #[test]
    fn un_codigo_con_una_vcard_devuelve_el_contacto() {
        let card =
            "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ana Pérez\r\nTEL:+54 11 5555 1234\r\nEND:VCARD\r\n";
        let contact = scan_contact(&qr_png(card)).unwrap();
        assert_eq!(contact.name, "Ana Pérez");
        assert_eq!(contact.phones.len(), 1);
        assert_eq!(contact.phones[0].value, "+54 11 5555 1234");
    }

    #[test]
    fn un_codigo_que_no_es_una_vcard_se_rechaza_como_no_tarjeta() {
        assert_eq!(
            scan_contact(&qr_png("https://vasak.example/")).unwrap_err(),
            SCAN_NOT_A_CARD
        );
    }

    #[test]
    fn una_imagen_lisa_sin_codigo_se_rechaza_como_sin_codigo() {
        let blank = image::GrayImage::from_pixel(200, 200, Luma([255u8]));
        assert_eq!(scan_contact(&png(&blank)).unwrap_err(), SCAN_NO_CODE);
    }

    #[test]
    fn bytes_que_no_son_una_imagen_se_rechazan() {
        assert_eq!(
            scan_contact(b"esto no es un PNG").unwrap_err(),
            SCAN_BAD_IMAGE
        );
    }

    #[test]
    fn sin_bytes_se_rechaza_como_imagen_mala() {
        assert_eq!(scan_contact(&[]).unwrap_err(), SCAN_BAD_IMAGE);
    }

    #[test]
    fn una_imagen_por_encima_del_tope_se_rechaza_sin_decodificar() {
        // Un PNG válido con una tarjeta, relleno tras el IEND (el decodificador
        // lo ignora): sin el tope se leería y devolvería el contacto.
        let mut big = qr_png("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ana\r\nEND:VCARD\r\n");
        assert!(scan_contact(&big).is_ok());
        big.resize(MAX_IMAGE_BYTES + 1, 0);
        assert_eq!(scan_contact(&big).unwrap_err(), SCAN_BAD_IMAGE);
    }

    #[test]
    fn una_imagen_con_dimensiones_enormes_se_rechaza_al_leer_la_cabecera() {
        // Chica en bytes (comprime a casi nada) pero declara más de 8192 de ancho:
        // sin el límite se decodificaría y daría «sin código», no «imagen mala».
        let wide = image::GrayImage::from_pixel(9000, 10, Luma([255u8]));
        assert_eq!(scan_contact(&png(&wide)).unwrap_err(), SCAN_BAD_IMAGE);
        let tall = image::GrayImage::from_pixel(10, 9000, Luma([255u8]));
        assert_eq!(scan_contact(&png(&tall)).unwrap_err(), SCAN_BAD_IMAGE);
    }

    #[test]
    fn el_comando_responde_igual_que_la_funcion() {
        assert_eq!(scan_vcard_qr(vec![]).unwrap_err(), SCAN_BAD_IMAGE);
    }
}
