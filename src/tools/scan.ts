/**
 * Leer un contacto de un código QR, escaneándolo con la cámara o de una imagen
 * (vasak-contacts#10).
 *
 * Lo que decodifica y entiende la tarjeta es el programa (`scan::scan_vcard_qr`,
 * Rust): una imagen cualquiera es entrada no confiable, y el parser de vCard que
 * ya tiene topes vive del lado de Rust. Acá va sólo lo que no toca el DOM —el
 * puente con el comando y la traducción de sus marcas de error—, para que se
 * pueda probar sin una cámara ni un lienzo. El manejo de la cámara en sí está en
 * `ScanDialog.vue`.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Contact } from '@/tools/address-book';

/**
 * El contacto que lee el programa del código QR de una imagen (bytes PNG o
 * JPEG). Rechaza con una de las marcas de `scan.rs` si no se pudo leer.
 */
export async function scanVcardQr(bytes: Uint8Array): Promise<Contact> {
	return invoke<Contact>('scan_vcard_qr', { bytes: Array.from(bytes) });
}

/** La clave de i18n para la marca de error que devuelve el comando. */
export function scanErrorKey(error: unknown): string {
	switch (String(error)) {
		case 'scan-bad-image':
			return 'scan.badImage';
		case 'scan-not-a-card':
			return 'scan.notACard';
		case 'scan-no-code':
			return 'scan.noCode';
		default:
			return 'scan.error';
	}
}
