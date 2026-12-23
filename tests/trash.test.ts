/**
 * La papelera (`src/tools/trash.ts`, vasak-contacts#9): el modelo puro del
 * borrado suave y su persistencia. El cableado con la agenda se prueba en
 * `use-agenda.test.ts`.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { emptyContact } from '@/tools/address-book';
import {
	addToTrash,
	daysAgo,
	expiredKeys,
	loadTrash,
	orphanKeys,
	removeFromTrash,
	saveTrash,
	TRASH_TTL_DAYS,
	type TrashEntry,
	trashedView,
	trashKey,
	visibleContacts,
} from '@/tools/trash';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

const ANA = emptyContact({ name: 'Ana Pérez', url: 'store:a1:https://x/ana.vcf', store_id: '1' });
const BRUNO = emptyContact({ name: 'Bruno Álvarez', url: 'store:a1:https://x/bruno.vcf', store_id: '2' });
const CARLA = emptyContact({ name: 'Carla', url: '', uid: 'uid-carla', store_id: '3' });

function entry(key: string, deletedAt: number): TrashEntry {
	return { key, name: key, accountId: 'a1', addressBookId: '1', deletedAt };
}

afterEach(() => {
	globalThis.localStorage?.clear();
});

describe('la identidad', () => {
	test('la clave es la url y, sin url, el uid', () => {
		expect(trashKey(ANA)).toBe('store:a1:https://x/ana.vcf');
		expect(trashKey(CARLA)).toBe('uid-carla');
	});
});

describe('addToTrash y removeFromTrash', () => {
	test('agrega la entrada con su nombre, su libreta y cuándo se borró', () => {
		const out = addToTrash([], ANA, NOW);

		expect(out).toEqual([
			{ key: trashKey(ANA), name: 'Ana Pérez', accountId: ANA.account_id, addressBookId: ANA.address_book_id, deletedAt: NOW },
		]);
	});

	test('la misma clave se reemplaza, no se duplica, y se actualiza el momento', () => {
		const una = addToTrash([], ANA, NOW);
		const dos = addToTrash(una, ANA, NOW + 5 * DAY);

		expect(dos).toHaveLength(1);
		expect(dos[0].deletedAt).toBe(NOW + 5 * DAY);
	});

	test('no muta la lista que recibe', () => {
		const original = [entry('x', 1)];
		const copia = structuredClone(original);

		addToTrash(original, ANA, NOW);
		removeFromTrash(original, 'x');

		expect(original).toEqual(copia);
	});

	test('removeFromTrash saca sólo la clave pedida', () => {
		const lista = [entry('a', 1), entry('b', 2)];

		expect(removeFromTrash(lista, 'a').map((e) => e.key)).toEqual(['b']);
		expect(removeFromTrash(lista, 'no-esta')).toHaveLength(2);
	});
});

describe('visibleContacts', () => {
	test('excluye por clave a los de la papelera', () => {
		const lista = addToTrash([], BRUNO, NOW);

		expect(visibleContacts([ANA, BRUNO, CARLA], lista).map((c) => c.name)).toEqual(['Ana Pérez', 'Carla']);
	});

	test('con la papelera vacía muestra todo', () => {
		expect(visibleContacts([ANA, BRUNO], [])).toHaveLength(2);
	});
});

describe('transiciones', () => {
	test('activo, papelera, restaurado: vuelve a verse', () => {
		let lista: TrashEntry[] = [];
		expect(visibleContacts([ANA], lista)).toHaveLength(1);

		lista = addToTrash(lista, ANA, NOW);
		expect(visibleContacts([ANA], lista)).toHaveLength(0);

		lista = removeFromTrash(lista, trashKey(ANA));
		expect(visibleContacts([ANA], lista)).toHaveLength(1);
	});

	test('activo, papelera, purgado: sale de la papelera y, si el almacén lo borró, no está en ningún lado', () => {
		let lista = addToTrash([], ANA, NOW);
		lista = removeFromTrash(lista, trashKey(ANA));
		const almacenDespues = [BRUNO];

		expect(lista).toEqual([]);
		expect(trashedView(almacenDespues, lista)).toEqual([]);
		expect(visibleContacts(almacenDespues, lista).map((c) => c.name)).toEqual(['Bruno Álvarez']);
	});
});

describe('trashedView', () => {
	test('sólo los presentes, el borrado más nuevo primero', () => {
		const lista = [
			{ ...entry(trashKey(ANA), NOW - 3 * DAY) },
			{ ...entry(trashKey(BRUNO), NOW - 1 * DAY) },
			{ ...entry(trashKey(CARLA), NOW - 2 * DAY) },
		];

		const vista = trashedView([ANA, BRUNO, CARLA], lista);

		expect(vista.map((v) => v.contact.name)).toEqual(['Bruno Álvarez', 'Carla', 'Ana Pérez']);
		expect(vista[0].deletedAt).toBe(NOW - 1 * DAY);
	});

	test('excluye a los huérfanos y a los contactos que no están en la papelera', () => {
		const lista = [entry(trashKey(ANA), NOW), entry('store:a1:https://x/borrado-en-servidor.vcf', NOW)];

		expect(trashedView([ANA, BRUNO], lista).map((v) => v.contact.name)).toEqual(['Ana Pérez']);
	});
});

describe('orphanKeys', () => {
	test('son las entradas cuyo contacto ya no está en el almacén', () => {
		const lista = [entry(trashKey(ANA), NOW), entry('fantasma', NOW)];

		expect(orphanKeys([ANA, BRUNO], lista)).toEqual(['fantasma']);
		expect(orphanKeys([], lista)).toEqual([trashKey(ANA), 'fantasma']);
		expect(orphanKeys([ANA], [])).toEqual([]);
	});
});

describe('expiredKeys', () => {
	test('el plazo por omisión es de 30 días', () => {
		expect(TRASH_TTL_DAYS).toBe(30);
	});

	test('expira justo a los 30 días y no un milisegundo antes', () => {
		const lista = [entry('justo', NOW - 30 * DAY), entry('casi', NOW - 30 * DAY + 1), entry('pasado', NOW - 45 * DAY)];

		expect(expiredKeys(lista, NOW)).toEqual(['justo', 'pasado']);
	});

	test('una fecha futura (reloj corrido) no expira', () => {
		expect(expiredKeys([entry('futura', NOW + 10 * DAY)], NOW)).toEqual([]);
	});

	test('respeta un plazo distinto', () => {
		expect(expiredKeys([entry('a', NOW - 8 * DAY)], NOW, 7)).toEqual(['a']);
		expect(expiredKeys([entry('a', NOW - 6 * DAY)], NOW, 7)).toEqual([]);
	});
});

describe('daysAgo', () => {
	test('cuenta días enteros', () => {
		expect(daysAgo(NOW, NOW)).toBe(0);
		expect(daysAgo(NOW - DAY + 1, NOW)).toBe(0);
		expect(daysAgo(NOW - DAY, NOW)).toBe(1);
		expect(daysAgo(NOW - 29.9 * DAY, NOW)).toBe(29);
		expect(daysAgo(NOW - 30 * DAY, NOW)).toBe(30);
	});

	test('nunca es negativo', () => {
		expect(daysAgo(NOW + 3 * DAY, NOW)).toBe(0);
	});
});

describe('saveTrash y loadTrash', () => {
	test('ida y vuelta con nombres unicode y claves raras', () => {
		const lista: TrashEntry[] = [
			{ key: 'store:a1:https://x/José Ñandú #1.vcf', name: 'José Ñandú 🌻', accountId: 'a1', addressBookId: '1', deletedAt: NOW },
			{ key: 'uid-李小龍#frag?q=1&x=ü', name: '李小龍', accountId: 'a2', addressBookId: 'libreta/2', deletedAt: NOW - DAY },
		];

		saveTrash(lista);

		expect(loadTrash()).toEqual(lista);
	});

	test('sin nada guardado está vacía', () => {
		expect(loadTrash()).toEqual([]);
	});

	test('descarta las entradas mal formadas y se queda con las buenas', () => {
		const buena = entry('buena', NOW);
		globalThis.localStorage.setItem(
			'vasak-contacts.trash',
			JSON.stringify([
				buena,
				null,
				'texto',
				{ key: '', name: 'sin clave', accountId: 'a', addressBookId: '1', deletedAt: NOW },
				{ key: 'k', name: 'sin fecha', accountId: 'a', addressBookId: '1' },
				{ key: 'k', name: 'fecha texto', accountId: 'a', addressBookId: '1', deletedAt: 'ayer' },
				{ key: 'k', name: 3, accountId: 'a', addressBookId: '1', deletedAt: NOW },
			])
		);

		expect(loadTrash()).toEqual([buena]);
	});

	test('si lo guardado no es una lista o no es JSON, está vacía', () => {
		globalThis.localStorage.setItem('vasak-contacts.trash', JSON.stringify({ key: 'x' }));
		expect(loadTrash()).toEqual([]);

		globalThis.localStorage.setItem('vasak-contacts.trash', '{no es json');
		expect(loadTrash()).toEqual([]);
	});
});
