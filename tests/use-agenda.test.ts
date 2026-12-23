/**
 * La agenda lee del almacén del sistema (`vasak-contacts#51`): el botón
 * «Actualizar» le pide una vuelta al sincronizador y relee, y el aviso de
 * cambios del plugin del almacén (`CHANGED_EVENT`) relee solo.
 *
 * `invoke` y `listen` son los dobles de `tests/dobles.ts`, por debajo del
 * paquete `@vasakgroup/plugin-vsk-store`: el bus y la comprobación del dueño
 * se prueban en el plugin, y la lectura del almacén en Rust
 * (`src-tauri/src/store.rs`).
 */

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { CHANGED_EVENT } from '@vasakgroup/plugin-vsk-store';
import { ActionButton } from '@vasakgroup/vue-libvasak';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { type EffectScope, effectScope } from 'vue';
import { useAgenda } from '@/composables/use-agenda';
import { emptyContact } from '@/tools/address-book';
import { bookKey, loadHiddenBooks } from '@/tools/library-filter';
import { loadTrash, saveTrash, type TrashEntry, trashKey } from '@/tools/trash';
import { REASK_LIMIT, STORE_PERMISSION_DENIED } from '@/tools/store-permission';
import AddressBookView from '@/views/AddressBookView.vue';
import { answerCommand, emit, invokedCommands, listenerCount, olvidarTodo } from './dobles';

/** El comando que vuelve a abrir el diálogo del permiso del almacén. */
const REQUEST_AGAIN = 'request_store_permission_again';

/** El pedido de «Actualizar» del plugin del almacén. */
const REQUEST_SYNC = 'plugin:vsk-store|request_sync';

const ANA = emptyContact({
	name: 'Ana Pérez',
	sort_key: 'Pérez, Ana',
	url: 'store:a1:https://x/ana.vcf',
});
const BRUNO = emptyContact({
	name: 'Bruno Álvarez',
	sort_key: 'Álvarez, Bruno',
	url: 'store:a2:https://x/bruno.vcf',
});

/** Un día en milisegundos, para fechar borrados viejos. */
const DAY = 24 * 60 * 60 * 1000;

/** Una entrada de papelera para un contacto, borrada en `deletedAt`. */
function trashEntry(c: ReturnType<typeof emptyContact>, deletedAt: number): TrashEntry {
	return { key: trashKey(c), name: c.name, accountId: c.account_id || 'a1', addressBookId: c.address_book_id, deletedAt };
}

const ACCOUNTS = [
	{ id: 'a1', nombre: 'ana@nube.ejemplo.com', necesita_reconectarse: false },
	{ id: 'a2', nombre: 'bruno@otra.ejemplo.com', necesita_reconectarse: false },
];

let scope: EffectScope | null = null;
let mounted: VueWrapper | null = null;

afterEach(() => {
	scope?.stop();
	scope = null;
	mounted?.unmount();
	mounted = null;
	olvidarTodo();
	globalThis.localStorage?.clear();
	document.body.innerHTML = '';
});

/** La agenda dentro de su propio alcance, como la usa una vista. */
function agenda() {
	scope = effectScope();
	const result = scope.run(() => useAgenda(() => 'es'));
	if (!result) throw new Error('el alcance no devolvió la agenda');
	return result;
}

/** Los comandos pedidos, sin los del idioma. */
function commands(): string[] {
	return invokedCommands.map((c) => c.command);
}

/** Cada cuenta contesta con sus contactos. */
function answerAccounts(byAccount: Record<string, ReturnType<typeof emptyContact>[]>) {
	answerCommand('listar_cuentas', () => ACCOUNTS);
	answerCommand('contactos_de_la_cuenta', (args) => ({
		libretas: [],
		contactos: byAccount[String(args?.accountId)] ?? [],
		fallos: [],
	}));
}

describe('las cuentas', () => {
	for (const [label, answer] of [
		['null', null],
		['un objeto', { error: 'no hay servicio' }],
		['un texto', 'cuentas'],
	] as const) {
		test(`una respuesta de listar_cuentas que no es una lista (${label}) es ninguna cuenta, sin aviso`, async () => {
			answerCommand('listar_cuentas', () => answer);
			const { cuentas, contactos, avisos, cargar } = agenda();

			await cargar();

			expect(cuentas.value).toEqual([]);
			expect(contactos.value).toEqual([]);
			expect(avisos.value).toEqual([]);
			expect(commands()).not.toContain('contactos_de_la_cuenta');
		});
	}
});

describe('refresh', () => {
	test('pide una vuelta de cada cuenta al sincronizador y después relee', async () => {
		answerAccounts({ a1: [ANA] });
		const { contactos, cargar, refresh } = agenda();
		await cargar();
		answerAccounts({ a1: [ANA], a2: [BRUNO] });
		invokedCommands.length = 0;

		await refresh();

		const sync = invokedCommands.find((c) => c.command === REQUEST_SYNC);
		expect(sync?.args).toEqual({ accountIds: ['a1', 'a2'] });
		const order = commands();
		expect(order.indexOf(REQUEST_SYNC)).toBeLessThan(order.indexOf('listar_cuentas'));
		expect(contactos.value.map((c) => c.name)).toEqual(['Ana Pérez', 'Bruno Álvarez']);
	});

	test('no le pide una vuelta a la cuenta que hay que reconectar', async () => {
		answerCommand('listar_cuentas', () => [
			{ id: 'a1', nombre: 'ana', necesita_reconectarse: false },
			{ id: 'a2', nombre: 'bruno', necesita_reconectarse: true },
		]);
		answerCommand('contactos_de_la_cuenta', () => ({ libretas: [], contactos: [], fallos: [] }));
		const { cargar, refresh } = agenda();
		await cargar();
		invokedCommands.length = 0;

		await refresh();

		const sync = invokedCommands.find((c) => c.command === REQUEST_SYNC);
		expect(sync?.args).toEqual({ accountIds: ['a1'] });
	});

	test('relee aunque pedir la vuelta falle', async () => {
		const quiet = spyOn(console, 'error').mockImplementation(() => {});
		try {
			answerAccounts({ a1: [ANA] });
			const { contactos, avisos, cargar, refresh } = agenda();
			await cargar();
			answerCommand(REQUEST_SYNC, () => {
				throw new Error('el sincronizador no está');
			});
			answerAccounts({ a1: [ANA], a2: [BRUNO] });

			await refresh();

			expect(contactos.value.map((c) => c.name)).toEqual(['Ana Pérez', 'Bruno Álvarez']);
			// No pudo pedir una vuelta, pero lo que hay se ve: no es un fallo de la agenda.
			expect(avisos.value).toEqual([]);
		} finally {
			quiet.mockRestore();
		}
	});

	test('el botón de actualizar de la ventana pide una vuelta y relee', async () => {
		answerAccounts({ a1: [ANA] });
		mounted = mount(AddressBookView, {
			attachTo: document.body.appendChild(document.createElement('div')),
		});
		await flushPromises();
		answerAccounts({ a1: [ANA], a2: [BRUNO] });
		invokedCommands.length = 0;

		const refresh = mounted
			.findAllComponents(ActionButton)
			.find((b) => b.props('icon') === 'view-refresh');
		expect(refresh).toBeDefined();
		await refresh?.trigger('click');
		await flushPromises();

		expect(commands()).toContain(REQUEST_SYNC);
		expect(commands()).toContain('listar_cuentas');
		expect(mounted.text()).toContain('Bruno Álvarez');
	});
});

describe('el aviso del almacén', () => {
	test('el aviso de cambios del almacén relee la agenda sola', async () => {
		answerAccounts({ a1: [ANA] });
		const { contactos, cargar } = agenda();
		await cargar();
		await flushPromises();
		answerAccounts({ a1: [ANA], a2: [BRUNO] });

		await emit(CHANGED_EVENT, { areas: ['contacts'] });
		await flushPromises();

		expect(contactos.value.map((c) => c.name)).toEqual(['Ana Pérez', 'Bruno Álvarez']);
	});

	test('al cerrar la vista se deja de escuchar', async () => {
		answerAccounts({ a1: [ANA] });
		agenda();
		await flushPromises();
		expect(listenerCount(CHANGED_EVENT)).toBe(1);

		scope?.stop();
		scope = null;
		invokedCommands.length = 0;
		await emit(CHANGED_EVENT, { areas: ['contacts'] });
		await flushPromises();

		expect(listenerCount(CHANGED_EVENT)).toBe(0);
		expect(commands()).toEqual([]);
	});

	test('cerrada antes de terminar de engancharse, igual se deja de escuchar', async () => {
		answerAccounts({ a1: [ANA] });
		// Una que sigue abierta sí escucha: lo que se mira abajo no es que nunca
		// se enganchó.
		const open = effectScope();
		open.run(() => useAgenda(() => 'es'));
		// Se cierra en el mismo tic, antes de que `listen` conteste.
		const closed = effectScope();
		closed.run(() => useAgenda(() => 'es'));
		closed.stop();
		await flushPromises();

		expect(listenerCount(CHANGED_EVENT)).toBe(1);
		open.stop();
		expect(listenerCount(CHANGED_EVENT)).toBe(0);
	});
});

describe('elegir qué libretas se ven y filtrar por categoría', () => {
	const ANA_P = emptyContact({
		name: 'Ana Pérez',
		sort_key: 'Pérez, Ana',
		url: 'store:a1:https://x/ana.vcf',
		address_book_id: 'personal',
		categories: ['Trabajo'],
	});
	const CARLA_T = emptyContact({
		name: 'Carla Soto',
		sort_key: 'Soto, Carla',
		url: 'store:a1:https://x/carla.vcf',
		address_book_id: 'trabajo',
		categories: ['Trabajo', 'Clientes'],
	});
	const BRUNO_P = emptyContact({
		name: 'Bruno Álvarez',
		sort_key: 'Álvarez, Bruno',
		url: 'store:a2:https://x/bruno.vcf',
		address_book_id: 'personal',
		categories: ['Amigos'],
	});

	/** Cada cuenta contesta con sus libretas y sus contactos. */
	function answerWithBooks() {
		answerCommand('listar_cuentas', () => ACCOUNTS);
		answerCommand('contactos_de_la_cuenta', (args) => {
			switch (String(args?.accountId)) {
				case 'a1':
					return {
						libretas: [
							{ url: 'personal', nombre: 'Personal' },
							{ url: 'trabajo', nombre: 'Trabajo' },
						],
						contactos: [ANA_P, CARLA_T],
						fallos: [],
					};
				case 'a2':
					return {
						libretas: [{ url: 'personal', nombre: 'Personal' }],
						contactos: [BRUNO_P],
						fallos: [],
					};
				default:
					return { libretas: [], contactos: [], fallos: [] };
			}
		});
	}

	test('junta las libretas de todas las cuentas, con la cuenta en la clave', async () => {
		answerWithBooks();
		const { addressBooks, cargar } = agenda();
		await cargar();

		expect(addressBooks.value.map((b) => b.key)).toEqual([
			bookKey('a1', 'personal'),
			bookKey('a1', 'trabajo'),
			bookKey('a2', 'personal'),
		]);
	});

	test('tagua cada contacto con su cuenta: dos libretas con el mismo id no se confunden', async () => {
		answerWithBooks();
		const { visibles, cargar } = agenda();
		await cargar();

		const ana = visibles.value.find((c) => c.name === 'Ana Pérez');
		const bruno = visibles.value.find((c) => c.name === 'Bruno Álvarez');
		expect(ana?.account_id).toBe('a1');
		expect(bruno?.account_id).toBe('a2');
	});

	test('ocultar una libreta saca a los suyos y lo recuerda', async () => {
		answerWithBooks();
		const { visibles, cargar, toggleBook } = agenda();
		await cargar();
		expect(visibles.value.map((c) => c.name)).toContain('Carla Soto');

		toggleBook(bookKey('a1', 'trabajo'));

		// Ordenados por apellido: Álvarez antes que Pérez.
		expect(visibles.value.map((c) => c.name)).toEqual(['Bruno Álvarez', 'Ana Pérez']);
		// Y se guardó, para la próxima vez que se abra.
		expect(loadHiddenBooks().has(bookKey('a1', 'trabajo'))).toBe(true);
	});

	test('una libreta oculta de antes se aplica al abrir', async () => {
		// La preferencia vive en el navegador de la ventana: una sesión anterior
		// la escribió, y al abrir ya no se ve esa libreta.
		globalThis.localStorage?.setItem(
			'vasak-contacts.hidden-address-books',
			JSON.stringify([bookKey('a2', 'personal')])
		);
		answerWithBooks();
		const { visibles, cargar } = agenda();
		await cargar();

		expect(visibles.value.map((c) => c.name)).not.toContain('Bruno Álvarez');
	});

	test('las categorías salen de las libretas que se ven', async () => {
		answerWithBooks();
		const { categories, cargar, toggleBook } = agenda();
		await cargar();
		// Están las de todas las libretas, ordenadas y sin repetir.
		expect(categories.value).toEqual(['Amigos', 'Clientes', 'Trabajo']);

		// Al ocultar «trabajo», sus categorías exclusivas se van de la lista.
		toggleBook(bookKey('a1', 'trabajo'));
		expect(categories.value).toEqual(['Amigos', 'Trabajo']);
	});

	test('filtrar por categoría muestra a quien esté en alguna, y se puede limpiar', async () => {
		answerWithBooks();
		const { visibles, cargar, toggleCategory, clearCategories } = agenda();
		await cargar();

		toggleCategory('Amigos');
		expect(visibles.value.map((c) => c.name)).toEqual(['Bruno Álvarez']);

		toggleCategory('Clientes');
		// Ordenados por apellido: Álvarez antes que Soto. Ana queda afuera: sólo
		// tiene «Trabajo».
		expect(visibles.value.map((c) => c.name)).toEqual(['Bruno Álvarez', 'Carla Soto']);

		clearCategories();
		expect(visibles.value).toHaveLength(3);
	});
});

describe('sin permiso para leer el almacén', () => {
	/** Las cuentas están, pero el almacén le dice que no a leer los contactos. */
	function answerDenied() {
		answerCommand('listar_cuentas', () => ACCOUNTS);
		answerCommand('contactos_de_la_cuenta', () => {
			throw STORE_PERMISSION_DENIED;
		});
	}

	test('el «no» del almacén deja la agenda en «sin permiso», sin aviso por cuenta', async () => {
		answerDenied();
		const { sinPermiso, contactos, avisos, cargar } = agenda();

		await cargar();

		expect(sinPermiso.value).toBe(true);
		expect(contactos.value).toEqual([]);
		// El almacén es uno solo: no se repite el mismo «no» por cada cuenta.
		expect(avisos.value).toEqual([]);
	});

	test('volver a pedir el permiso lo pide y relee; con el permiso dado, se apaga', async () => {
		answerDenied();
		answerCommand(REQUEST_AGAIN, () => undefined);
		const { sinPermiso, contactos, cargar, pedirPermisoDeNuevo } = agenda();
		await cargar();
		expect(sinPermiso.value).toBe(true);

		// La persona concede: ahora el almacén contesta.
		answerCommand('contactos_de_la_cuenta', (args) => ({
			libretas: [],
			contactos: String(args?.accountId) === 'a1' ? [ANA] : [BRUNO],
			fallos: [],
		}));
		invokedCommands.length = 0;

		const error = await pedirPermisoDeNuevo();

		expect(error).toBeNull();
		// Pidió volver a abrir el diálogo y después releyó.
		expect(commands()).toContain(REQUEST_AGAIN);
		expect(commands()).toContain('listar_cuentas');
		expect(sinPermiso.value).toBe(false);
		expect(contactos.value.map((c) => c.name)).toEqual(['Ana Pérez', 'Bruno Álvarez']);
	});

	test('si no se pudo ni pedir, devuelve la marca y no relee', async () => {
		answerDenied();
		answerCommand(REQUEST_AGAIN, () => {
			throw REASK_LIMIT;
		});
		const { sinPermiso, cargar, pedirPermisoDeNuevo } = agenda();
		await cargar();
		invokedCommands.length = 0;

		const error = await pedirPermisoDeNuevo();

		expect(error).toBe(REASK_LIMIT);
		// Sólo intentó pedir: sin reintento, la agenda sigue sin permiso.
		expect(commands()).toEqual([REQUEST_AGAIN]);
		expect(sinPermiso.value).toBe(true);
	});

	test('la vista muestra el botón, y al apretarlo pide y relee', async () => {
		answerDenied();
		answerCommand(REQUEST_AGAIN, () => undefined);
		mounted = mount(AddressBookView, {
			attachTo: document.body.appendChild(document.createElement('div')),
		});
		await flushPromises();

		const boton = mounted
			.findAllComponents(ActionButton)
			.find((b) => b.props('label') === 'permiso.pedir');
		expect(boton).toBeDefined();

		// La persona concede antes de apretar.
		answerCommand('contactos_de_la_cuenta', () => ({ libretas: [], contactos: [ANA], fallos: [] }));
		invokedCommands.length = 0;

		await boton?.trigger('click');
		await flushPromises();

		expect(commands()).toContain(REQUEST_AGAIN);
		expect(commands()).toContain('listar_cuentas');
		expect(mounted.text()).toContain('Ana Pérez');
	});

	test('la vista dice por qué no se pudo volver a pedir', async () => {
		answerDenied();
		answerCommand(REQUEST_AGAIN, () => {
			throw REASK_LIMIT;
		});
		mounted = mount(AddressBookView, {
			attachTo: document.body.appendChild(document.createElement('div')),
		});
		await flushPromises();

		const boton = mounted
			.findAllComponents(ActionButton)
			.find((b) => b.props('label') === 'permiso.pedir');
		await boton?.trigger('click');
		await flushPromises();

		// Sin catálogo, `t()` devuelve la clave: alcanza para ver que el aviso del
		// techo se mostró y no el genérico.
		expect(mounted.text()).toContain('permiso.limite');
	});
});

describe('crear, editar y borrar', () => {
	/** Ana, con lo que hace falta para borrarla: número local y cuenta. */
	const ANA_LOCAL = emptyContact({
		name: 'Ana Pérez',
		sort_key: 'Pérez, Ana',
		url: 'store:a1:https://x/ana.vcf',
		store_id: '7',
		address_book_id: '1',
	});

	test('saveContact le pide al almacén guardar y después relee', async () => {
		answerAccounts({ a1: [ANA] });
		const { saveContact } = agenda();
		answerCommand('save_contact', () => '101');
		invokedCommands.length = 0;

		const error = await saveContact({
			accountId: 'a1',
			addressBookId: '1',
			payload: { full_name: 'Nueva' },
			ifMatch: '',
		});

		expect(error).toBeNull();
		const guardar = invokedCommands.find((c) => c.command === 'save_contact');
		expect(guardar?.args).toEqual({
			accountId: 'a1',
			addressBookId: '1',
			payload: { full_name: 'Nueva' },
			ifMatch: '',
		});
		// Después de guardar relee, para que lo nuevo aparezca.
		expect(commands()).toContain('listar_cuentas');
	});

	test('saveContact devuelve el error crudo cuando el almacén dice que no', async () => {
		answerAccounts({ a1: [ANA] });
		const { saveContact } = agenda();
		answerCommand('save_contact', () => {
			throw new Error('store-permission-denied');
		});

		const error = await saveContact({
			accountId: 'a1',
			addressBookId: '1',
			payload: {},
			ifMatch: '',
		});

		// Crudo: la vista lo traduce (no la agenda).
		expect(error).toContain('store-permission-denied');
	});

	test('deleteContact es un borrado suave: no invoca delete_contact y lo manda a la papelera', async () => {
		answerAccounts({ a1: [ANA_LOCAL] });
		const { contactos, cargar, deleteContact, elegir, elegido, visibles, trashedContacts } = agenda();
		await cargar();
		const ana = contactos.value[0];
		elegir(ana);
		invokedCommands.length = 0;

		const error = deleteContact(ana);

		expect(error).toBeNull();
		// Nada se escribe en el almacén: no hay nada que sincronizar al servidor.
		expect(commands()).not.toContain('delete_contact');
		// Sale de la lista y, como estaba abierto, se cierra.
		expect(visibles.value).toHaveLength(0);
		expect(elegido.value).toBeNull();
		// Sigue en el almacén crudo y aparece en la papelera.
		expect(contactos.value).toHaveLength(1);
		expect(trashedContacts.value.map((t) => t.contact.name)).toEqual(['Ana Pérez']);
	});

	test('deleteContact no hace nada sin número local', async () => {
		answerAccounts({ a1: [ANA] });
		const { contactos, cargar, deleteContact, visibles, trashedContacts } = agenda();
		await cargar();
		invokedCommands.length = 0;

		const error = deleteContact(contactos.value[0]);

		expect(error).toBe('no-store-id');
		expect(commands()).not.toContain('delete_contact');
		expect(visibles.value).toHaveLength(1);
		expect(trashedContacts.value).toHaveLength(0);
	});

	test('lo que está en la papelera sigue oculto en una agenda nueva (se persiste)', async () => {
		answerAccounts({ a1: [ANA_LOCAL] });
		const primera = agenda();
		await primera.cargar();
		primera.deleteContact(primera.contactos.value[0]);
		scope?.stop();

		const segunda = agenda();
		await segunda.cargar();

		expect(segunda.visibles.value).toHaveLength(0);
		expect(segunda.trashedContacts.value).toHaveLength(1);
	});

	test('restoreFromTrash lo devuelve a la lista y lo saca de la papelera', async () => {
		answerAccounts({ a1: [ANA_LOCAL] });
		const { contactos, cargar, deleteContact, restoreFromTrash, visibles, trashedContacts } = agenda();
		await cargar();
		const ana = contactos.value[0];
		deleteContact(ana);
		invokedCommands.length = 0;

		restoreFromTrash(trashedContacts.value[0].contact.url);

		expect(visibles.value.map((c) => c.name)).toEqual(['Ana Pérez']);
		expect(trashedContacts.value).toHaveLength(0);
		expect(commands()).not.toContain('delete_contact');
	});

	test('purgeFromTrash hace el borrado real con el número local y el ETag, y lo suelta', async () => {
		answerAccounts({ a1: [ANA_LOCAL] });
		const { contactos, cargar, deleteContact, purgeFromTrash, trashedContacts } = agenda();
		await cargar();
		const ana = contactos.value[0];
		deleteContact(ana);
		// Al purgar, el almacén ya no lo devuelve.
		answerAccounts({ a1: [] });
		answerCommand('delete_contact', () => undefined);
		invokedCommands.length = 0;

		const error = await purgeFromTrash(ana);

		expect(error).toBeNull();
		const borrar = invokedCommands.find((c) => c.command === 'delete_contact');
		expect(borrar?.args).toEqual({ accountId: 'a1', contactId: '7', ifMatch: '' });
		expect(trashedContacts.value).toHaveLength(0);
		expect(contactos.value).toHaveLength(0);
	});

	test('purgeFromTrash avisa y deja la entrada en la papelera si el almacén falla', async () => {
		answerAccounts({ a1: [ANA_LOCAL] });
		const { contactos, cargar, deleteContact, purgeFromTrash, trashedContacts } = agenda();
		await cargar();
		const ana = contactos.value[0];
		deleteContact(ana);
		answerCommand('delete_contact', () => {
			throw new Error('el bus se cortó');
		});

		const error = await purgeFromTrash(ana);

		expect(error).toContain('el bus se cortó');
		expect(trashedContacts.value.map((t) => t.contact.name)).toEqual(['Ana Pérez']);
	});

	test('purgeFromTrash de un huérfano sólo suelta la entrada, sin invocar', async () => {
		answerAccounts({ a1: [ANA_LOCAL] });
		const { contactos, cargar, deleteContact, purgeFromTrash } = agenda();
		await cargar();
		const ana = contactos.value[0];
		deleteContact(ana);
		invokedCommands.length = 0;

		const error = await purgeFromTrash({ ...ana, store_id: '' });

		expect(error).toBeNull();
		expect(commands()).not.toContain('delete_contact');
		expect(loadTrash()).toHaveLength(0);
	});

	test('emptyTrash borra de verdad cada contacto de la papelera y la vacía', async () => {
		const BEA = emptyContact({
			name: 'Bea Gómez',
			sort_key: 'Gómez, Bea',
			url: 'store:a1:https://x/bea.vcf',
			store_id: '8',
			address_book_id: '1',
		});
		answerAccounts({ a1: [ANA_LOCAL, BEA] });
		const { contactos, cargar, deleteContact, emptyTrash, trashedContacts } = agenda();
		await cargar();
		for (const c of [...contactos.value]) deleteContact(c);
		answerAccounts({ a1: [] });
		answerCommand('delete_contact', () => undefined);
		invokedCommands.length = 0;

		const error = await emptyTrash();

		expect(error).toBeNull();
		const borrados = invokedCommands
			.filter((c) => c.command === 'delete_contact')
			.map((c) => (c.args as { contactId: string }).contactId)
			.sort();
		expect(borrados).toEqual(['7', '8']);
		expect(trashedContacts.value).toHaveLength(0);
		expect(loadTrash()).toHaveLength(0);
	});

	test('emptyTrash conserva el que falla y devuelve el error', async () => {
		answerAccounts({ a1: [ANA_LOCAL] });
		const { contactos, cargar, deleteContact, emptyTrash } = agenda();
		await cargar();
		deleteContact(contactos.value[0]);
		answerCommand('delete_contact', () => {
			throw new Error('no se pudo');
		});

		const error = await emptyTrash();

		expect(error).toContain('no se pudo');
		expect(loadTrash()).toHaveLength(1);
	});

	test('purgeExpired purga de verdad lo que pasó los 30 días y deja lo reciente', async () => {
		const VIEJA = emptyContact({
			name: 'Vieja Borrada',
			sort_key: 'Borrada, Vieja',
			url: 'store:a1:https://x/vieja.vcf',
			store_id: '9',
			address_book_id: '1',
		});
		answerAccounts({ a1: [ANA_LOCAL, VIEJA] });
		const ahora = Date.now();
		saveTrash([
			trashEntry(VIEJA, ahora - 31 * DAY),
			trashEntry(ANA_LOCAL, ahora - 2 * DAY),
		]);
		const { cargar, purgeExpired, trashedContacts } = agenda();
		await cargar();
		answerCommand('delete_contact', () => undefined);
		invokedCommands.length = 0;

		await purgeExpired();

		const borrados = invokedCommands.filter((c) => c.command === 'delete_contact');
		expect(borrados.map((c) => c.args)).toEqual([{ accountId: 'a1', contactId: '9', ifMatch: '' }]);
		expect(trashedContacts.value.map((t) => t.contact.name)).toEqual(['Ana Pérez']);
	});

	test('purgeExpired limpia un huérfano sin invocar nada', async () => {
		answerAccounts({ a1: [] });
		saveTrash([trashEntry(ANA_LOCAL, Date.now() - DAY)]);
		const { cargar, purgeExpired } = agenda();
		await cargar();
		invokedCommands.length = 0;

		await purgeExpired();

		expect(commands()).not.toContain('delete_contact');
		expect(loadTrash()).toHaveLength(0);
	});

	/** Respuestas propias: a1 se lee bien o no según `a1Lee`. */
	function answerA1(contactos: ReturnType<typeof emptyContact>[], a1Lee: boolean) {
		answerCommand('listar_cuentas', () => [
			{ id: 'a1', nombre: 'ana@nube.ejemplo.com', necesita_reconectarse: !a1Lee },
		]);
		answerCommand('contactos_de_la_cuenta', () => ({ libretas: [], contactos, fallos: [] }));
	}

	test('un huérfano de una cuenta leída bien se suelta sin invocar nada (purgeExpired)', async () => {
		answerA1([], true);
		saveTrash([trashEntry(ANA_LOCAL, Date.now() - DAY)]);
		const { cargar, purgeExpired } = agenda();
		await cargar();
		invokedCommands.length = 0;

		await purgeExpired();

		expect(commands()).not.toContain('delete_contact');
		expect(loadTrash()).toHaveLength(0);
	});

	test('un contacto ausente de una cuenta que no se leyó conserva su marca (purgeExpired)', async () => {
		answerA1([], false);
		saveTrash([trashEntry(ANA_LOCAL, Date.now() - DAY)]);
		const { cargar, purgeExpired } = agenda();
		await cargar();

		await purgeExpired();

		expect(loadTrash().map((e) => e.name)).toEqual(['Ana Pérez']);
	});

	test('si la lectura de la cuenta falla, la marca sigue y el contacto no reaparece (purgeExpired)', async () => {
		answerCommand('listar_cuentas', () => [
			{ id: 'a1', nombre: 'ana@nube.ejemplo.com', necesita_reconectarse: false },
		]);
		answerCommand('contactos_de_la_cuenta', () => {
			throw new Error('sin red');
		});
		saveTrash([trashEntry(ANA_LOCAL, Date.now() - DAY)]);
		const { cargar, purgeExpired, cuentas, visibles } = agenda();
		await cargar();
		expect(cuentas.value).toHaveLength(1);

		await purgeExpired();
		expect(loadTrash()).toHaveLength(1);

		// La cuenta vuelve: el contacto sigue oculto.
		answerA1([ANA_LOCAL], true);
		await cargar();
		expect(visibles.value).toHaveLength(0);
	});

	test('emptyTrash no suelta la marca de un ausente de una cuenta que no se leyó', async () => {
		answerA1([], false);
		saveTrash([trashEntry(ANA_LOCAL, Date.now() - DAY)]);
		const { cargar, emptyTrash } = agenda();
		await cargar();
		invokedCommands.length = 0;

		const error = await emptyTrash();

		expect(error).toBeNull();
		expect(commands()).not.toContain('delete_contact');
		expect(loadTrash().map((e) => e.name)).toEqual(['Ana Pérez']);
	});

	test('emptyTrash suelta el huérfano de una cuenta leída bien', async () => {
		answerA1([], true);
		saveTrash([trashEntry(ANA_LOCAL, Date.now() - DAY)]);
		const { cargar, emptyTrash } = agenda();
		await cargar();

		await emptyTrash();

		expect(loadTrash()).toHaveLength(0);
	});

	test('emptyTrash no borra al que se restauró mientras esperaba el borrado de otro', async () => {
		const BRUNO_LOCAL = emptyContact({
			name: 'Bruno Álvarez',
			sort_key: 'Álvarez, Bruno',
			url: 'store:a1:https://x/bruno.vcf',
			store_id: '8',
			address_book_id: '1',
		});
		answerAccounts({ a1: [ANA_LOCAL, BRUNO_LOCAL] });
		const { contactos, cargar, deleteContact, emptyTrash, restoreFromTrash, visibles, trashedContacts } =
			agenda();
		await cargar();
		for (const c of [...contactos.value]) deleteContact(c);
		// Al borrar a Ana, la persona restaura a Bruno.
		answerCommand('delete_contact', (args) => {
			if ((args as { contactId: string }).contactId === '7') {
				restoreFromTrash('store:a1:https://x/bruno.vcf');
				// El almacén ya no devuelve a Ana, que acaba de borrarse.
				answerAccounts({ a1: [BRUNO_LOCAL] });
			}
			return undefined;
		});
		invokedCommands.length = 0;

		await emptyTrash();

		const borrados = invokedCommands
			.filter((c) => c.command === 'delete_contact')
			.map((c) => (c.args as { contactId: string }).contactId);
		expect(borrados).toEqual(['7']);
		expect(visibles.value.map((c) => c.name)).toEqual(['Bruno Álvarez']);
		expect(trashedContacts.value).toHaveLength(0);
	});

	test('contactosActivos no incluye a los de la papelera, pero contactos sí', async () => {
		answerAccounts({ a1: [ANA_LOCAL, BRUNO] });
		const { contactos, contactosActivos, cargar, deleteContact } = agenda();
		await cargar();

		deleteContact(contactos.value.find((c) => c.name === 'Ana Pérez') as typeof ANA_LOCAL);

		expect(contactosActivos.value.map((c) => c.name)).toEqual(['Bruno Álvarez']);
		expect(contactos.value.map((c) => c.name).sort()).toEqual(['Ana Pérez', 'Bruno Álvarez']);
	});

	test('un contacto en la papelera no cuenta como posible repetido', async () => {
		const mail = [{ label: '', value: 'ana@x.com' }];
		const A1 = emptyContact({
			name: 'Ana Pérez',
			sort_key: 'Pérez, Ana',
			url: 'store:a1:https://x/ana1.vcf',
			store_id: '1',
			emails: mail,
		});
		const A2 = emptyContact({
			name: 'Ana Perez',
			sort_key: 'Perez, Ana',
			url: 'store:a2:https://x/ana2.vcf',
			emails: mail,
		});
		answerAccounts({ a1: [A1], a2: [A2] });
		const { cargar, duplicateCount, deleteContact, contactos } = agenda();
		await cargar();
		expect(duplicateCount.value).toBe(2);

		deleteContact(contactos.value.find((c) => c.store_id === '1') as typeof A1);

		expect(duplicateCount.value).toBe(0);
	});
});

describe('posibles repetidos', () => {
	const mail = (value: string) => [{ label: '', value }];
	const ANA_1 = emptyContact({
		name: 'Ana Pérez',
		sort_key: 'Pérez, Ana',
		url: 'store:a1:https://x/ana1.vcf',
		emails: mail('ana@x.com'),
	});
	const ANA_2 = emptyContact({
		name: 'Ana Perez',
		sort_key: 'Perez, Ana',
		url: 'store:a2:https://x/ana2.vcf',
		emails: mail('ANA@x.com'),
	});
	const LUIS = emptyContact({ name: 'Luis Gil', sort_key: 'Gil, Luis', url: 'store:a1:https://x/luis.vcf' });

	function answerWithRepeated() {
		answerAccounts({ a1: [ANA_1, LUIS], a2: [ANA_2] });
	}

	test('cuenta las tarjetas repetidas y el filtro está apagado al empezar', async () => {
		answerWithRepeated();
		const { duplicateCount, onlyDuplicates, visibles, cargar } = agenda();
		await cargar();

		expect(duplicateCount.value).toBe(2);
		expect(onlyDuplicates.value).toBe(false);
		expect(visibles.value).toHaveLength(3);
	});

	test('toggleOnlyDuplicates deja sólo a los candidatos, y vuelve', async () => {
		answerWithRepeated();
		const { visibles, cargar, toggleOnlyDuplicates } = agenda();
		await cargar();

		toggleOnlyDuplicates();
		expect(visibles.value.map((c) => c.name).sort()).toEqual(['Ana Perez', 'Ana Pérez']);

		toggleOnlyDuplicates();
		expect(visibles.value).toHaveLength(3);
	});

	test('sin repetidos el conteo es cero', async () => {
		answerAccounts({ a1: [ANA, BRUNO] });
		const { duplicateCount, cargar } = agenda();
		await cargar();

		expect(duplicateCount.value).toBe(0);
	});
});

describe('la búsqueda en el servidor', () => {
	const SERVER_URL = 'https://x/zoe.vcf';
	const ZOE = emptyContact({ name: 'Zoe Servidor', sort_key: 'Servidor, Zoe', url: SERVER_URL });
	const SEARCH = 'buscar_en_servidor';

	/** Las cuentas de siempre y lo que el servidor contesta a cada una. */
	function answerServer(byAccount: Record<string, ReturnType<typeof emptyContact>[]>, fallos: string[] = []) {
		answerAccounts({ a1: [ANA] });
		answerCommand(SEARCH, (args) => ({
			libretas: [],
			contactos: byAccount[String(args?.accountId)] ?? [],
			fallos,
		}));
	}

	function searches() {
		return invokedCommands.filter((c) => c.command === SEARCH);
	}

	test('lo que contesta el servidor se suma a la agenda con su cuenta y la marca del servidor', async () => {
		answerServer({ a1: [ZOE] });
		const { contactos, visibles, consulta, cargar, buscarEnServidor } = agenda();
		await cargar();
		consulta.value = 'Zoe';

		await buscarEnServidor();

		const zoe = contactos.value.find((c) => c.name === 'Zoe Servidor');
		expect(zoe?.from_server).toBe(true);
		expect(zoe?.account_id).toBe('a1');
		expect(visibles.value.map((c) => c.name)).toContain('Zoe Servidor');
		expect(searches()[0]?.args).toEqual({ accountId: 'a1', query: 'Zoe' });
	});

	test('no dobla al contacto que el almacén ya bajó (el servidor lo da con el href pelado) y suma el que falta', async () => {
		const BARE_ANA_URL = 'https://x/ana.vcf';
		answerCommand('listar_cuentas', () => ACCOUNTS);
		answerCommand('contactos_de_la_cuenta', (args) => ({
			libretas: [],
			contactos: args?.accountId === 'a1' ? [ANA] : [],
			fallos: [],
		}));
		answerCommand(SEARCH, (args) => ({
			libretas: [],
			contactos: args?.accountId === 'a1' ? [{ ...ANA, url: BARE_ANA_URL }, ZOE] : [],
			fallos: [],
		}));
		const { contactos, consulta, cargar, buscarEnServidor } = agenda();
		await cargar();
		consulta.value = 'a';

		await buscarEnServidor();

		const anas = contactos.value.filter((c) => c.name === 'Ana Pérez');
		expect(anas).toHaveLength(1);
		expect(anas[0]?.url).toBe(ANA.url);
		expect(anas[0]?.from_server).toBeUndefined();
		const zoes = contactos.value.filter((c) => c.name === 'Zoe Servidor');
		expect(zoes).toHaveLength(1);
		expect(zoes[0]?.url).toBe(SERVER_URL);
		expect(zoes[0]?.from_server).toBe(true);
	});

	test('los fallos del servidor y la cuenta que lanza llegan a los avisos sin cortar a las demás', async () => {
		answerAccounts({ a1: [ANA] });
		answerCommand(SEARCH, (args) => {
			if (args?.accountId === 'a1') throw new Error('sin red');
			return { libretas: [], contactos: [ZOE], fallos: ['libreta rota'] };
		});
		const { contactos, avisos, consulta, cargar, buscarEnServidor } = agenda();
		await cargar();
		consulta.value = 'Zoe';

		await buscarEnServidor();

		expect(avisos.value.some((a) => a.startsWith('ana@nube.ejemplo.com:') && a.includes('sin red'))).toBe(true);
		expect(avisos.value).toContain('libreta rota');
		expect(contactos.value.map((c) => c.name)).toContain('Zoe Servidor');
	});

	test('sin nada que buscar no le pega al servidor', async () => {
		answerServer({ a1: [ZOE] });
		const { consulta, cargar, buscarEnServidor } = agenda();
		await cargar();

		for (const vacia of ['', '   ']) {
			consulta.value = vacia;
			await buscarEnServidor();
		}

		expect(searches()).toHaveLength(0);
	});

	test('no consulta la cuenta que hay que reconectar', async () => {
		answerCommand('listar_cuentas', () => [
			{ id: 'a1', nombre: 'ana', necesita_reconectarse: false },
			{ id: 'a2', nombre: 'bruno', necesita_reconectarse: true },
		]);
		answerCommand('contactos_de_la_cuenta', () => ({ libretas: [], contactos: [], fallos: [] }));
		answerCommand(SEARCH, () => ({ libretas: [], contactos: [], fallos: [] }));
		const { consulta, cargar, buscarEnServidor } = agenda();
		await cargar();
		consulta.value = 'Zoe';

		await buscarEnServidor();

		expect(searches().map((c) => c.args?.accountId)).toEqual(['a1']);
	});

	test('la vista ofrece buscar en el servidor cuando no hay resultados locales y muestra lo que vuelve', async () => {
		answerServer({ a1: [ZOE] });
		mounted = mount(AddressBookView, {
			attachTo: document.body.appendChild(document.createElement('div')),
		});
		await flushPromises();
		await mounted.find('input[type="search"], input').setValue('Zoe');
		await flushPromises();

		const boton = mounted.find('[data-testid="search-server"]');
		expect(boton.exists()).toBe(true);
		await boton.trigger('click');
		await flushPromises();

		expect(searches()).toHaveLength(ACCOUNTS.length);
		expect(mounted.text()).toContain('Zoe Servidor');
		// La fila del contacto del servidor lleva la insignia (t() devuelve la clave).
		expect(mounted.text()).toContain('lista.delServidor');
	});
});
