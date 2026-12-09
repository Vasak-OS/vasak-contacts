/**
 * El diálogo de escaneo (vasak-contacts#10): los topes y las carreras que se
 * pueden probar sin cámara. El arranque de la cámara (getUserMedia) no corre en
 * happy-dom y no se cubre acá.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { mount } from '@vue/test-utils';
import ScanDialog from '@/components/contacts/ScanDialog.vue';
import { emptyContact } from '@/tools/address-book';
import { answerCommand, invokedCommands, olvidarTodo } from './dobles';

afterEach(() => {
	olvidarTodo();
	document.body.innerHTML = '';
});

function dialog() {
	return mount(ScanDialog, {
		attachTo: document.body.appendChild(document.createElement('div')),
		props: { open: true },
	});
}

/** Elige un archivo en el selector oculto, como lo haría el sistema. */
async function pick(wrapper: ReturnType<typeof dialog>, file: File) {
	const input = document.body.querySelector<HTMLInputElement>('[data-testid="scan-file"]');
	if (!input) throw new Error('no está el selector de archivos');
	Object.defineProperty(input, 'files', { value: [file], configurable: true });
	input.dispatchEvent(new Event('change'));
	await wrapper.vm.$nextTick();
}

const scans = () => invokedCommands.filter((c) => c.command === 'scan_vcard_qr');

describe('el diálogo de escaneo', () => {
	test('una imagen de más de 12 MiB se rechaza sin leerla ni mandarla al programa', async () => {
		const wrapper = dialog();
		const big = new File([new Uint8Array(1)], 'grande.png', { type: 'image/png' });
		Object.defineProperty(big, 'size', { value: 12 * 1024 * 1024 + 1 });

		await pick(wrapper, big);

		expect(scans()).toHaveLength(0);
		expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('scan.badImage');
		wrapper.unmount();
	});

	test('el resultado de un escaneo en vuelo se descarta si el diálogo se cerró', async () => {
		const ana = emptyContact({ name: 'Ana Pérez' });
		let resolve!: (c: unknown) => void;
		const pending = new Promise((r) => {
			resolve = r;
		});
		answerCommand('scan_vcard_qr', () => pending);
		const wrapper = dialog();

		await pick(wrapper, new File([new Uint8Array([1, 2])], 'qr.png', { type: 'image/png' }));
		// Esperar a que la lectura del archivo termine y el comando quede en vuelo.
		while (scans().length === 0) await new Promise((r) => setTimeout(r, 0));

		await wrapper.setProps({ open: false });
		resolve(ana);
		await new Promise((r) => setTimeout(r, 0));

		expect(wrapper.emitted('scanned')).toBeUndefined();
		wrapper.unmount();
	});
});
