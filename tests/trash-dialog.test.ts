/**
 * El diálogo de la papelera (`TrashDialog.vue`, vasak-contacts#9): purgar un
 * contacto confirma y emite el contacto **vigente**, no la copia que había al
 * abrir la confirmación (su `etag` pudo cambiar con una sincronización).
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import TrashDialog from '@/components/contacts/TrashDialog.vue';
import { type Contact, emptyContact } from '@/tools/address-book';
import { olvidarTodo } from './dobles';

let wrapper: VueWrapper | null = null;

afterEach(() => {
	wrapper?.unmount();
	wrapper = null;
	olvidarTodo();
	document.body.innerHTML = '';
});

function ana(etag: string): Contact {
	return emptyContact({
		name: 'Ana Pérez',
		url: 'store:a1:https://x/ana.vcf',
		account_id: 'a1',
		store_id: '7',
		etag,
	});
}

function click(testid: string) {
	const el = document.body.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	if (!el) throw new Error(`no hay ${testid}`);
	el.click();
}

describe('purgar desde el diálogo de la papelera', () => {
	test('emite el contacto vigente y no el etag viejo de cuando se abrió la confirmación', async () => {
		wrapper = mount(TrashDialog, {
			attachTo: document.body.appendChild(document.createElement('div')),
			props: { open: true, trashed: [{ contact: ana('A'), deletedAt: Date.now() }] },
		});
		await flushPromises();
		click('trash-purge');
		await flushPromises();

		// El almacén sincronizó mientras la confirmación estaba abierta.
		await wrapper.setProps({ trashed: [{ contact: ana('B'), deletedAt: Date.now() }] });
		click('trash-purge-confirm');
		await flushPromises();

		const emitidos = wrapper.emitted('purge') ?? [];
		expect(emitidos).toHaveLength(1);
		expect((emitidos[0] as [Contact])[0].etag).toBe('B');
	});

	test('si el contacto ya no está en la papelera al confirmar, no emite nada', async () => {
		wrapper = mount(TrashDialog, {
			attachTo: document.body.appendChild(document.createElement('div')),
			props: { open: true, trashed: [{ contact: ana('A'), deletedAt: Date.now() }] },
		});
		await flushPromises();
		click('trash-purge');
		await flushPromises();

		await wrapper.setProps({ trashed: [] });
		click('trash-purge-confirm');
		await flushPromises();

		expect(wrapper.emitted('purge')).toBeUndefined();
	});
});
