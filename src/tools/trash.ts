/**
 * La papelera: un borrado **suave** y reversible (vasak-contacts#9).
 *
 * ── Por qué es un overlay local y no un borrado de verdad ───────────────────
 *
 * Borrar un contacto del almacén (`delete_contact` → `DeleteContact`) encola un
 * borrado que `vasak-accounts-sync` **propaga al servidor** (CardDAV): se ve en
 * que un cambio local puede ser `op: "delete"` (ver `store::ConflictItem`). Un
 * borrado suave no puede hacer eso: la persona quiere poder arrepentirse, y
 * mandar el borrado al servidor apenas toca la papelera lo haría irreversible
 * del otro lado.
 *
 * Así que la papelera **no escribe nada en el almacén**: marca la identidad del
 * contacto como «en la papelera» en una preferencia de la ventana —igual que las
 * fusiones (`merge.ts`), las libretas ocultas (`library-filter.ts`) y la tarjeta
 * propia (`own-card.ts`)— y la lista lo esconde. El contacto sigue en el almacén
 * y en el servidor, intacto. Por eso:
 *
 *  - **Borrar (suave)** no sincroniza nada: no se tocó el almacén.
 *  - **Restaurar** lo vuelve a mostrar tal cual: nunca se fue.
 *  - **Purgar** —y sólo purgar— llama al borrado de verdad, que recién ahí
 *    propaga el borrado al servidor.
 *  - Lo que la sync traiga mientras tanto (una edición desde otro dispositivo)
 *    actualiza el almacén en silencio; al restaurar se ve la versión vigente. Si
 *    el contacto se borró en el servidor, la sync lo saca del almacén y la
 *    entrada queda **huérfana** (ver `orphanKeys`): ya no hay nada que restaurar.
 *
 * Modo de falla seguro: si no se puede leer la preferencia, no hay papelera y los
 * borrados suaves reaparecen. Nunca se pierde un contacto: nada de esto es
 * destructivo salvo la purga, que es explícita.
 */

import type { Contact } from '@/tools/address-book';
import { ownCardKey } from '@/tools/own-card';

const TRASH_KEY = 'vasak-contacts.trash';

/**
 * Cuántos días queda un contacto en la papelera antes de purgarse solo. Un mes
 * es tiempo de sobra para darse cuenta de un borrado sin querer, y no deja la
 * papelera creciendo para siempre.
 */
export const TRASH_TTL_DAYS = 30;

/** Milisegundos en un día, para la política de expiración y «hace cuánto». */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Un contacto en la papelera. Se guarda su **identidad** (`ownCardKey`: la
 * `url` estable, o el `uid` si no hay), no el número de la base ni la tarjeta
 * entera: el número puede cambiar entre lecturas (ver `store::identity`) y la
 * tarjeta sigue viva en el almacén, así que la papelera no necesita copiarla.
 * `name`, `accountId` y `addressBookId` son sólo para la fila de la papelera
 * cuando el contacto ya no está a mano (huérfano). `deletedAt` es el momento del
 * borrado, en milisegundos, para la política y para «borrado hace…».
 */
export interface TrashEntry {
	key: string;
	name: string;
	accountId: string;
	addressBookId: string;
	deletedAt: number;
}

/** La identidad con la que la papelera reconoce a un contacto. */
export function trashKey(contact: Contact): string {
	return ownCardKey(contact);
}

/**
 * Manda un contacto a la papelera. Si ya estaba (mismo `key`), se reemplaza la
 * entrada —no se duplica— y se actualiza el momento del borrado. Devuelve una
 * lista nueva; no muta la que recibe.
 */
export function addToTrash(entries: TrashEntry[], contact: Contact, now: number): TrashEntry[] {
	const key = trashKey(contact);
	const sinEsta = entries.filter((entry) => entry.key !== key);
	return [
		...sinEsta,
		{
			key,
			name: contact.name,
			accountId: contact.account_id,
			addressBookId: contact.address_book_id,
			deletedAt: now,
		},
	];
}

/** Saca una entrada de la papelera por su `key` (restaurar o purgar). */
export function removeFromTrash(entries: TrashEntry[], key: string): TrashEntry[] {
	return entries.filter((entry) => entry.key !== key);
}

/** El conjunto de claves en la papelera, para filtrar rápido. */
function keySet(entries: TrashEntry[]): Set<string> {
	return new Set(entries.map((entry) => entry.key));
}

/**
 * Los contactos que **no** están en la papelera: la lista principal. Se filtra
 * sobre el origen, antes que cualquier otro filtro (fusiones, libretas,
 * categorías, duplicados), para que un contacto en la papelera no aparezca en
 * ninguna parte ni se proponga como repetido.
 */
export function visibleContacts(contacts: Contact[], entries: TrashEntry[]): Contact[] {
	const enPapelera = keySet(entries);
	return contacts.filter((contact) => !enPapelera.has(trashKey(contact)));
}

/** Un contacto en la papelera, con cuándo se borró, para la vista de la papelera. */
export interface TrashedContact {
	contact: Contact;
	deletedAt: number;
}

/**
 * Los contactos de la papelera que **todavía están** en el almacén, emparejados
 * con su contacto vivo —para mostrar su nombre y sus datos actuales— y ordenados
 * del borrado más reciente al más viejo. Los huérfanos (en la papelera pero ya
 * no en el almacén, porque se borraron en el servidor) no entran acá: se listan
 * aparte con `orphanKeys`.
 */
export function trashedView(contacts: Contact[], entries: TrashEntry[]): TrashedContact[] {
	const porClave = new Map<string, Contact>();
	for (const contact of contacts) {
		const key = trashKey(contact);
		if (!porClave.has(key)) porClave.set(key, contact);
	}
	return entries
		.map((entry) => {
			const contact = porClave.get(entry.key);
			return contact ? { contact, deletedAt: entry.deletedAt } : null;
		})
		.filter((item): item is TrashedContact => item !== null)
		.sort((a, b) => b.deletedAt - a.deletedAt);
}

/**
 * Las claves de la papelera cuyo contacto ya **no** está en el almacén: se
 * borró en el servidor mientras estaba en la papelera. No hay nada que
 * restaurar, y purgarlos es sólo soltar la entrada. Sirve para limpiarlas.
 */
export function orphanKeys(contacts: Contact[], entries: TrashEntry[]): string[] {
	const presentes = new Set(contacts.map(trashKey));
	return entries.filter((entry) => !presentes.has(entry.key)).map((entry) => entry.key);
}

/**
 * Las claves que ya pasaron el plazo de la papelera (`TRASH_TTL_DAYS`): se
 * purgan solas. El plazo se mide contra `now`; una entrada con una fecha futura
 * —un reloj que se corrió— no se purga antes de tiempo.
 */
export function expiredKeys(
	entries: TrashEntry[],
	now: number,
	ttlDays = TRASH_TTL_DAYS
): string[] {
	const limite = ttlDays * DAY_MS;
	return entries.filter((entry) => now - entry.deletedAt >= limite).map((entry) => entry.key);
}

/**
 * Cuántos días enteros pasaron desde el borrado, para «borrado hace…». Nunca
 * negativo: una fecha futura cuenta como hoy (0).
 */
export function daysAgo(deletedAt: number, now: number): number {
	return Math.max(0, Math.floor((now - deletedAt) / DAY_MS));
}

/** Lee la papelera guardada. Si no se puede, está vacía. Defensivo como `merge.ts`. */
export function loadTrash(): TrashEntry[] {
	try {
		const raw = globalThis.localStorage?.getItem(TRASH_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(isEntry);
	} catch {
		return [];
	}
}

/** Si un valor leído es una entrada de papelera con los campos que hacen falta. */
function isEntry(value: unknown): value is TrashEntry {
	if (typeof value !== 'object' || value === null) return false;
	const entry = value as Record<string, unknown>;
	return (
		typeof entry.key === 'string' &&
		entry.key.length > 0 &&
		typeof entry.name === 'string' &&
		typeof entry.accountId === 'string' &&
		typeof entry.addressBookId === 'string' &&
		typeof entry.deletedAt === 'number' &&
		Number.isFinite(entry.deletedAt)
	);
}

/** Guarda la papelera. Si no se puede, vale para esta sesión igual. */
export function saveTrash(entries: TrashEntry[]): void {
	try {
		globalThis.localStorage?.setItem(TRASH_KEY, JSON.stringify(entries));
	} catch {
		// No recordar la papelera no rompe lo que se está viendo.
	}
}
