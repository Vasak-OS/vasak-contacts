/**
 * Importar un `.vcf` (vasak-contacts#9): marcar qué tarjetas del archivo ya
 * están en la agenda, pasar una tarjeta leída al formulario de creación, y el
 * botón de la ventana que abre el diálogo.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { ActionButton } from '@vasakgroup/vue-libvasak';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { type Contact, emptyContact } from '@/tools/address-book';
import { buildContactPatch } from '@/tools/contact-patch';
import { existingCount, formStateFromContact, markExisting } from '@/tools/import-vcf';
import AddressBookView from '@/views/AddressBookView.vue';
import { answerCommand, olvidarTodo } from './dobles';

const withUid = (uid: string, name = 'x'): Contact => emptyContact({ uid, name });

describe('markExisting', () => {
	test('una tarjeta con el mismo UID que una de la agenda sale como repetida', () => {
		const [entry] = markExisting([withUid('abc-1', 'Ana')], [withUid('abc-1', 'Otra')]);

		expect(entry?.exists).toBe(true);
		expect(entry?.contact.name).toBe('Ana');
	});

	test('una tarjeta con un UID que no está sale como nueva', () => {
		const [entry] = markExisting([withUid('nuevo')], [withUid('viejo')]);

		expect(entry?.exists).toBe(false);
	});

	test('urn:uuid:ABC entrante contra ABC existente es la misma tarjeta, y al revés', () => {
		expect(markExisting([withUid('urn:uuid:ABC')], [withUid('ABC')])[0]?.exists).toBe(true);
		expect(markExisting([withUid('ABC')], [withUid('urn:uuid:ABC')])[0]?.exists).toBe(true);
		expect(markExisting([withUid('  ABC  ')], [withUid('ABC')])[0]?.exists).toBe(true);
	});

	test('una tarjeta sin UID nunca cuenta como repetida, aunque haya existentes sin UID', () => {
		const entries = markExisting([withUid('', 'Sin uid')], [withUid('', 'Otra sin uid')]);

		expect(entries[0]?.exists).toBe(false);
	});

	test('un UID de puros blancos tampoco cuenta como repetido', () => {
		expect(markExisting([withUid('   ')], [withUid('   ')])[0]?.exists).toBe(false);
	});

	test('no deduplica dentro del archivo: dos con el mismo UID, ninguno en la agenda, ambas nuevas', () => {
		const entries = markExisting([withUid('dup', 'Uno'), withUid('dup', 'Dos')], [withUid('otro')]);

		expect(entries.map((e) => e.exists)).toEqual([false, false]);
		expect(entries.map((e) => e.contact.name)).toEqual(['Uno', 'Dos']);
	});

	test('conserva el orden y marca cada una por separado', () => {
		const entries = markExisting(
			[withUid('a'), withUid('b'), withUid('c')],
			[withUid('c'), withUid('a')]
		);

		expect(entries.map((e) => e.exists)).toEqual([true, false, true]);
	});

	test('acepta cualquier iterable de existentes y una agenda vacía no marca nada', () => {
		expect(markExisting([withUid('a')], new Set([withUid('a')]))[0]?.exists).toBe(true);
		expect(markExisting([withUid('a')], [])[0]?.exists).toBe(false);
		expect(markExisting([], [withUid('a')])).toEqual([]);
	});
});

describe('existingCount', () => {
	test('cuenta sólo las que ya están', () => {
		const entries = markExisting(
			[withUid('a'), withUid('b'), withUid('c'), withUid('')],
			[withUid('a'), withUid('c')]
		);

		expect(existingCount(entries)).toBe(2);
	});

	test('sin entradas son cero', () => {
		expect(existingCount([])).toBe(0);
	});
});

describe('formStateFromContact', () => {
	const completo = emptyContact({
		name: 'Ana Pérez',
		organization: 'Vasak',
		notes: 'una nota',
		emails: [
			{ label: 'work', value: 'ana@x.com' },
			{ label: '', value: 'ana2@x.com' },
		],
		phones: [{ label: 'cell', value: '1155551234' }],
		addresses: [
			{
				label: 'home',
				po_box: '',
				extended: '',
				street: 'Calle 1',
				locality: 'CABA',
				region: 'BA',
				postal_code: '1000',
				country: 'AR',
			},
		],
		related: [
			{ kind: 'spouse', name: 'Beto', target_uid: '' },
			{ kind: 'child', name: '', target_uid: 'uid-hijo' },
		],
	});

	test('mapea los siete campos que el almacén sabe guardar', () => {
		const state = formStateFromContact(completo);

		expect(state.fullName).toBe('Ana Pérez');
		expect(state.organization).toBe('Vasak');
		expect(state.note).toBe('una nota');
		expect(state.emails).toEqual([
			{ label: 'work', value: 'ana@x.com' },
			{ label: '', value: 'ana2@x.com' },
		]);
		expect(state.phones).toEqual([{ label: 'cell', value: '1155551234' }]);
		expect(state.addresses).toEqual(completo.addresses);
	});

	test('las relaciones pasan de kind/name a label/value y se descartan las que no tienen nombre', () => {
		expect(formStateFromContact(completo).related).toEqual([{ label: 'spouse', value: 'Beto' }]);
	});

	test('una relación con nombre sólo de blancos también se descarta', () => {
		const c = emptyContact({ related: [{ kind: 'friend', name: '   ', target_uid: '' }] });

		expect(formStateFromContact(c).related).toEqual([]);
	});

	test('las direcciones son copias: editar el estado no toca la tarjeta leída', () => {
		const state = formStateFromContact(completo);
		const primera = state.addresses[0];
		if (!primera) throw new Error('falta la dirección');
		primera.street = 'Otra';

		expect(completo.addresses[0]?.street).toBe('Calle 1');
	});

	test('armado con buildContactPatch en modo crear sale el parche de los siete campos', () => {
		const patch = buildContactPatch(formStateFromContact(completo), { mode: 'create' });

		expect(patch.full_name).toBe('Ana Pérez');
		expect(patch.organization).toBe('Vasak');
		expect(patch.note).toBe('una nota');
		expect(patch.emails).toEqual([
			{ value: 'ana@x.com', label: 'work' },
			{ value: 'ana2@x.com' },
		]);
		expect(patch.phones).toEqual([{ value: '1155551234', label: 'cell' }]);
		expect(patch.addresses).toEqual([
			{
				label: 'home',
				po_box: '',
				extended: '',
				street: 'Calle 1',
				city: 'CABA',
				region: 'BA',
				postal_code: '1000',
				country: 'AR',
			},
		]);
		expect(patch.related).toEqual([{ value: 'Beto', label: 'spouse' }]);
		expect('id' in patch).toBe(false);
	});

	test('una tarjeta vacía no manda nada que escribir', () => {
		const patch = buildContactPatch(formStateFromContact(emptyContact()), { mode: 'create' });

		expect(patch.full_name).toBeNull();
		expect(patch.emails).toBeNull();
		expect(patch.related).toBeNull();
	});
});

describe('el botón «Importar»', () => {
	let mounted: VueWrapper | null = null;

	afterEach(() => {
		mounted?.unmount();
		mounted = null;
		olvidarTodo();
		document.body.innerHTML = '';
	});

	async function montar(lectura: () => unknown) {
		answerCommand('listar_cuentas', () => [
			{ id: 'a1', nombre: 'ana@nube.ejemplo.com', necesita_reconectarse: false },
		]);
		answerCommand('contactos_de_la_cuenta', lectura);
		mounted = mount(AddressBookView, {
			attachTo: document.body.appendChild(document.createElement('div')),
		});
		await flushPromises();
	}

	const boton = () =>
		mounted
			?.findAllComponents(ActionButton)
			.find((b) => b.attributes('data-testid') === 'import-vcf');

	test('aparece cuando hay una libreta donde poner lo importado', async () => {
		await montar(() => ({
			libretas: [{ url: 'store:a1:/libreta', nombre: 'Personal' }],
			contactos: [],
			fallos: [],
		}));

		expect(boton()).toBeDefined();
	});

	test('al clickearlo se abre el diálogo de importar', async () => {
		await montar(() => ({
			libretas: [{ url: 'store:a1:/libreta', nombre: 'Personal' }],
			contactos: [],
			fallos: [],
		}));
		expect(document.querySelector('[data-testid="import-choose"]')).toBeNull();

		await boton()?.trigger('click');
		await flushPromises();

		expect(document.querySelector('[data-testid="import-choose"]')).not.toBeNull();
	});

	test('sin libretas no aparece: no hay dónde poner lo leído', async () => {
		await montar(() => ({ libretas: [], contactos: [], fallos: [] }));

		expect(boton()).toBeUndefined();
	});

	test('con el almacén negado no aparece', async () => {
		await montar(() => {
			throw 'store-permission-denied';
		});

		expect(boton()).toBeUndefined();
	});
});
