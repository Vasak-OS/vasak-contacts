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

	test('dos decodificados de la misma sesión emiten una sola tarjeta', async () => {
		const resolvers: ((c: unknown) => void)[] = [];
		answerCommand(
			'scan_vcard_qr',
			() => new Promise((r) => resolvers.push(r))
		);
		const wrapper = dialog();
		const png = () => new File([new Uint8Array([1])], 'qr.png', { type: 'image/png' });

		await pick(wrapper, png());
		await pick(wrapper, png());
		while (resolvers.length < 2) await new Promise((r) => setTimeout(r, 0));
		resolvers[0](emptyContact({ name: 'Ana' }));
		resolvers[1](emptyContact({ name: 'Beto' }));
		await new Promise((r) => setTimeout(r, 0));

		expect(wrapper.emitted('scanned')).toHaveLength(1);
		wrapper.unmount();
	});

	test('una cámara que llega después del desmontaje se suelta', async () => {
		// En el camino de la imagen no se ve: Vue ignora los `emit` de un
		// componente desmontado. Lo que se nota es la cámara que se queda prendida.
		let stops = 0;
		const media = new MediaStream();
		media.getTracks = () => [{ stop: () => stops++ } as unknown as MediaStreamTrack];
		let grant!: (m: MediaStream) => void;
		const oldDevices = (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: { getUserMedia: () => new Promise<MediaStream>((r) => (grant = r)) },
		});
		try {
			const wrapper = mount(ScanDialog, {
				attachTo: document.body.appendChild(document.createElement('div')),
				props: { open: false },
			});
			await wrapper.setProps({ open: true });
			await new Promise((r) => setTimeout(r, 0));
			wrapper.unmount();
			grant(media);
			await new Promise((r) => setTimeout(r, 0));

			expect(stops).toBe(1);
		} finally {
			Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: oldDevices });
		}
	});

	test('un play() tardío de una sesión cerrada no suelta la cámara de la reapertura', async () => {
		const stopped: string[] = [];
		const fakeStream = (id: string) => {
			const stream = new MediaStream();
			stream.getTracks = () => [{ stop: () => stopped.push(id) } as unknown as MediaStreamTrack];
			return stream;
		};
		const streams = [fakeStream('uno'), fakeStream('dos')];
		const plays: (() => void)[] = [];
		const nav = navigator as unknown as { mediaDevices?: unknown };
		const oldDevices = nav.mediaDevices;
		const oldPlay = HTMLMediaElement.prototype.play;
		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: { getUserMedia: async () => streams.shift() },
		});
		HTMLMediaElement.prototype.play = () => new Promise<void>((r) => plays.push(r));
		const wait = () => new Promise((r) => setTimeout(r, 0));
		try {
			const wrapper = mount(ScanDialog, {
				attachTo: document.body.appendChild(document.createElement('div')),
				props: { open: false },
			});
			await wrapper.setProps({ open: true }); // sesión 1: play() colgado
			await wait();
			await wrapper.setProps({ open: false });
			await wrapper.setProps({ open: true }); // reapertura: stream «dos»
			await wait();
			stopped.length = 0;

			plays[0](); // termina tarde el play() de la sesión 1
			await wait();

			expect(stopped).not.toContain('dos');
			wrapper.unmount();
		} finally {
			Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: oldDevices });
			HTMLMediaElement.prototype.play = oldPlay;
		}
	});
});
