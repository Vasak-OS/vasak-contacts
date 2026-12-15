/**
 * El preámbulo que comparten los diálogos de importar (`.vcf` y CSV): pedir el
 * archivo al sistema y traducir las marcas de error del backend.
 */

import { beforeEach, describe, expect, test } from 'bun:test';
import { importReadErrorText, pickImportFile } from '@/tools/import-dialog';
import { answerCommand, invokedCommands, olvidarTodo } from './dobles';

/** Una `t` que devuelve la clave, salvo el aviso de error, que lleva `{0}`. */
const t = (key: string) => (key === 'importar.error' ? 'Error: {0}' : key);

describe('importReadErrorText', () => {
	test('un archivo demasiado grande se traduce a su clave', () => {
		expect(importReadErrorText(t, 'import-file-too-large')).toBe('importar.archivoGrande');
	});

	test('demasiados contactos se traduce a su clave', () => {
		expect(importReadErrorText(t, 'import-too-many')).toBe('importar.demasiados');
	});

	test('un archivo sin contactos se traduce a su clave', () => {
		expect(importReadErrorText(t, 'import-no-cards')).toBe('importar.vacio');
	});

	test('una marca desconocida se muestra dentro del aviso de error', () => {
		expect(importReadErrorText(t, 'disco-roto')).toBe('Error: disco-roto');
	});
});

describe('pickImportFile', () => {
	beforeEach(() => {
		olvidarTodo();
	});

	test('devuelve la ruta cuando se eligió un archivo', async () => {
		answerCommand('plugin:dialog|open', () => '/home/a/contactos.csv');
		expect(await pickImportFile(t, 'CSV', 'csv')).toEqual({
			kind: 'picked',
			ruta: '/home/a/contactos.csv',
		});
	});

	test('si el sistema devuelve una lista, toma el primero', async () => {
		answerCommand('plugin:dialog|open', () => ['/home/a/uno.vcf', '/home/a/dos.vcf']);
		expect(await pickImportFile(t, 'vCard', 'vcf')).toEqual({
			kind: 'picked',
			ruta: '/home/a/uno.vcf',
		});
	});

	test('cancelar el diálogo no es un error', async () => {
		answerCommand('plugin:dialog|open', () => null);
		expect(await pickImportFile(t, 'CSV', 'csv')).toEqual({ kind: 'cancelled' });
	});

	test('una ruta vacía o una lista vacía cuentan como cancelado', async () => {
		answerCommand('plugin:dialog|open', () => '');
		expect(await pickImportFile(t, 'CSV', 'csv')).toEqual({ kind: 'cancelled' });
		answerCommand('plugin:dialog|open', () => []);
		expect(await pickImportFile(t, 'CSV', 'csv')).toEqual({ kind: 'cancelled' });
	});

	test('si el diálogo falla, devuelve el error ya traducido', async () => {
		answerCommand('plugin:dialog|open', () => {
			throw 'sin portal';
		});
		expect(await pickImportFile(t, 'CSV', 'csv')).toEqual({
			kind: 'error',
			message: 'Error: sin portal',
		});
	});

	test('pide un solo archivo, no una carpeta, filtrado por la extensión', async () => {
		answerCommand('plugin:dialog|open', () => null);
		await pickImportFile(t, 'CSV', 'csv');
		const pedido = invokedCommands.find((c) => c.command === 'plugin:dialog|open');
		expect(pedido?.args?.options).toMatchObject({
			multiple: false,
			directory: false,
			filters: [{ name: 'CSV', extensions: ['csv'] }],
		});
	});
});
