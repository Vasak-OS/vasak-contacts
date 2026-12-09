/**
 * Leer un contacto de un código QR (vasak-contacts#10).
 *
 * Lo que decodifica la imagen vive en Rust (`scan.rs`, probado ahí); acá se
 * prueba el puente con el comando y la traducción de sus marcas de error.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { emptyContact } from '@/tools/address-book';
import { scanErrorKey, scanVcardQr } from '@/tools/scan';
import { answerCommand, invokedCommands, olvidarTodo } from './dobles';

afterEach(olvidarTodo);

describe('las marcas de error del escaneo', () => {
	test.each([
		['scan-bad-image', 'scan.badImage'],
		['scan-not-a-card', 'scan.notACard'],
		['scan-no-code', 'scan.noCode'],
	])('la marca %s se traduce con %s', (marca, clave) => {
		expect(scanErrorKey(marca)).toBe(clave);
	});

	test('una marca desconocida, o un error que no es texto, cae en el mensaje genérico', () => {
		expect(scanErrorKey('algo-raro')).toBe('scan.error');
		expect(scanErrorKey(new Error('scan-no-code'))).toBe('scan.error');
		expect(scanErrorKey(undefined)).toBe('scan.error');
	});
});

describe('pedirle el contacto al programa', () => {
	test('le pasa los bytes como lista de números y devuelve lo que el comando contesta', async () => {
		const ana = emptyContact({ name: 'Ana Pérez' });
		answerCommand('scan_vcard_qr', () => ana);

		const result = await scanVcardQr(new Uint8Array([1, 2, 255]));

		expect(result).toEqual(ana);
		expect(invokedCommands.filter((c) => c.command === 'scan_vcard_qr')).toEqual([
			{ command: 'scan_vcard_qr', args: { bytes: [1, 2, 255] } },
		]);
	});

	test('si el comando rechaza, el rechazo llega tal cual para traducir la marca', async () => {
		answerCommand('scan_vcard_qr', () => Promise.reject('scan-no-code'));

		const error = await scanVcardQr(new Uint8Array([0])).catch((e) => e);

		expect(scanErrorKey(error)).toBe('scan.noCode');
	});
});
