/**
 * La lógica de importar un `.vcf` a la agenda (vasak-contacts#9), aparte de la
 * ventana y sin nada de Vue: marcar qué tarjetas entrantes ya están, y pasar una
 * tarjeta leída al estado del formulario para armar el parche de creación. La
 * pantalla de confirmación (`ImportDialog.vue`) es fina y delega acá, porque los
 * `.vue` no cuentan para la cobertura.
 *
 * Qué se importa de cada tarjeta lo decide el camino de escritura de #2
 * (`save_contact`/`put_contact`): nombre, organización, nota, correos,
 * teléfonos, direcciones y relaciones. Lo demás —foto, cumpleaños, webs,
 * categorías— no tiene por dónde entrar al almacén, así que no se manda. Es la
 * misma escritura conservadora del formulario (`contact-patch.ts`); acá se
 * reusa, no se duplica.
 */

import type { Contact } from './address-book';
import type { ContactFormState } from './contact-patch';
import { normalizeUid } from './relations';

/** Una tarjeta del archivo, lista para la vista previa. */
export interface ImportEntry {
	/** La tarjeta interpretada que vino del archivo. */
	contact: Contact;
	/**
	 * Si ya hay una tarjeta con este `UID` en la agenda: un `UID` repetido es la
	 * misma tarjeta que ya está. Se marca —no se esconde— para que la persona
	 * decida; por defecto la vista la deja sin elegir, para no duplicar sin querer.
	 */
	exists: boolean;
}

/**
 * Marca cada tarjeta entrante según si su `UID` ya está en la agenda.
 *
 * El `UID` se compara **normalizado** —sin el prefijo `urn:uuid:` y sin blancos
 * de los costados—, el mismo criterio con que `relations.ts` y `duplicates.ts`
 * reconocen una tarjeta: así una tarjeta exportada con `urn:uuid:ABC` y su copia
 * ya bajada como `ABC` se reconocen como la misma. Una tarjeta sin `UID` nunca
 * cuenta como repetida: sin identidad no se puede afirmar que ya esté (dos
 * personas distintas pueden no tener `UID`).
 *
 * No se deduplica dentro del propio archivo: si el `.vcf` trae dos veces la
 * misma tarjeta, se muestran las dos y la persona ve qué hay.
 */
export function markExisting(incoming: Contact[], existing: Iterable<Contact>): ImportEntry[] {
	const have = new Set<string>();
	for (const contact of existing) {
		const key = normalizeUid(contact.uid);
		if (key) {
			have.add(key);
		}
	}
	return incoming.map((contact) => {
		const key = normalizeUid(contact.uid);
		return { contact, exists: key.length > 0 && have.has(key) };
	});
}

/** Cuántas de las entradas ya están en la agenda. */
export function existingCount(entries: ImportEntry[]): number {
	return entries.reduce((total, entry) => total + (entry.exists ? 1 : 0), 0);
}

/**
 * El estado de formulario a partir de una tarjeta leída, para armar el parche de
 * creación con `buildContactPatch(state, { mode: 'create' })`.
 *
 * Mapea sólo los campos que el almacén sabe guardar. Las relaciones de la
 * tarjeta (`kind`/`name`) pasan a la forma del formulario (`label`/`value`), sin
 * las que llegan sólo como `target_uid` sin nombre: un vínculo sin a quién
 * nombrar no se puede escribir. `buildContactPatch` ya recorta y saca lo vacío.
 */
export function formStateFromContact(contact: Contact): ContactFormState {
	return {
		fullName: contact.name,
		organization: contact.organization,
		note: contact.notes,
		emails: contact.emails.map((email) => ({ label: email.label, value: email.value })),
		phones: contact.phones.map((phone) => ({ label: phone.label, value: phone.value })),
		addresses: contact.addresses.map((address) => ({ ...address })),
		related: contact.related
			.map((relation) => ({ label: relation.kind, value: relation.name }))
			.filter((relation) => relation.value.trim().length > 0),
	};
}
