import { invoke } from '@tauri-apps/api/core';
import type { UnlistenFn } from '@tauri-apps/api/event';
import {
	type AccountSyncStatus,
	onStoreChanged,
	onSyncStatus,
	requestSync,
	type SyncRequestFailure,
	syncStatus,
} from '@vasakgroup/plugin-vsk-store';
import { computed, onScopeDispose, ref } from 'vue';
import { type Contact, searchContacts, sortContacts } from '@/tools/address-book';
import type { ConflictChoice, ConflictDetail } from '@/tools/conflict';
import { duplicateCount as countDuplicates, findDuplicates } from '@/tools/duplicates';
import {
	type AddressBook,
	collectAddressBooks,
	collectCategories,
	filterByBooks,
	filterByCategories,
	loadHiddenBooks,
	saveHiddenBooks,
} from '@/tools/library-filter';
import { applyLocalMerges, loadMerges, saveMerges } from '@/tools/merge';
import { ownCardKey } from '@/tools/own-card';
import { isStorePermissionDenied } from '@/tools/store-permission';
import {
	addToTrash,
	expiredKeys,
	loadTrash,
	removeFromTrash,
	saveTrash,
	type TrashedContact,
	trashedView,
	trashKey,
	visibleContacts,
} from '@/tools/trash';

/** Una cuenta conectada que tiene libretas. */
export interface Cuenta {
	id: string;
	nombre: string;
	/**
	 * Si hay que reconectarla desde Configuración.
	 *
	 * Se muestra igual: una cuenta que desaparece de la lista parece una cuenta
	 * que se borró, y la persona no sabría que le falta hacer algo.
	 */
	necesita_reconectarse: boolean;
}

/** Una libreta dentro de una cuenta. */
export interface Libreta {
	url: string;
	nombre: string;
}

interface LecturaDeCuenta {
	libretas: Libreta[];
	contactos: Contact[];
	fallos: string[];
}

/**
 * La agenda: qué cuentas hay, quién está anotado y qué se está buscando.
 *
 * ── Por qué se busca acá y no en el servidor ────────────────────────────────
 *
 * Los contactos se traen todos al abrir. Buscar sobre lo que ya está en memoria
 * es instantáneo y no le pega al servidor con cada tecla; una agenda de mil
 * contactos son unos pocos megabytes.
 */
export function useAgenda(locale: () => string) {
	const cuentas = ref<Cuenta[]>([]);
	const contactos = ref<Contact[]>([]);
	const elegido = ref<Contact | null>(null);
	const consulta = ref('');
	const cargando = ref(false);
	/** Lo que impidió leer algo, en el idioma de lo que la persona puede hacer. */
	const avisos = ref<string[]>([]);
	/**
	 * Si el almacén negó el permiso para leer los contactos. El almacén es uno
	 * solo para todas las cuentas: si lo niega, lo niega para todas y la agenda
	 * queda vacía. Entonces la vista muestra el estado de «sin permiso» con el
	 * botón de volver a pedirlo, en vez de un aviso técnico por cada cuenta.
	 */
	const sinPermiso = ref(false);

	/** Las libretas de todas las cuentas, para elegir cuáles se ven. */
	const addressBooks = ref<AddressBook[]>([]);
	/**
	 * Qué libretas se ocultaron. Es preferencia de quien mira, así que se
	 * recuerda en el navegador de la ventana entre una sesión y la siguiente.
	 * Ver `tools/library-filter.ts`.
	 */
	const hiddenBooks = ref<Set<string>>(loadHiddenBooks());
	/**
	 * Qué categorías se eligieron para filtrar. No se recuerda: es un filtro del
	 * momento, como la búsqueda escrita.
	 */
	const selectedCategories = ref<Set<string>>(new Set());

	/**
	 * Cuál es la carga vigente.
	 *
	 * Sin esto, dos actualizaciones seguidas dejan dos pedidos en el aire y gana
	 * el que conteste último. En una agenda eso se ve como contactos que
	 * aparecen y desaparecen sin motivo.
	 */
	let vigente = 0;

	/**
	 * Las fusiones locales confirmadas, por las claves de sus miembros. Es
	 * preferencia de la ventana, reversible y no toca el servidor. Ver `merge.ts`.
	 */
	const localMerges = ref<string[][]>(loadMerges());
	/**
	 * La papelera: los contactos borrados en suave (vasak-contacts#9). Es una
	 * preferencia de la ventana, reversible y que **no toca el servidor** —igual
	 * que las fusiones—: el contacto sigue en el almacén, sólo se esconde. Ver
	 * `trash.ts`.
	 */
	const trash = ref(loadTrash());
	/**
	 * Las cuentas que la última carga pudo leer de verdad (el almacén contestó
	 * con sus contactos). Una cuenta que hay que reconectar, o cuya lectura falló,
	 * **no** entra: sus contactos faltan sin que estén borrados. Es lo que deja
	 * distinguir un huérfano real —borrado en el servidor— de un contacto que
	 * simplemente no se pudo leer esta vez, antes de soltar su marca de papelera.
	 */
	const cuentasLeidas = ref<Set<string>>(new Set());
	/**
	 * La agenda sin los de la papelera. Se filtra acá, sobre el origen, antes que
	 * las fusiones y los filtros: un contacto en la papelera no aparece en ningún
	 * lado ni se propone como repetido.
	 */
	const activos = computed(() => visibleContacts(contactos.value, trash.value));
	/**
	 * La agenda con las fusiones aplicadas: cada grupo unido aparece como una
	 * sola tarjeta. Todo lo de abajo —filtros, detección, orden— trabaja sobre
	 * esto, así una tarjeta ya unida no se vuelve a proponer como repetida.
	 */
	const merged = computed(() => applyLocalMerges(activos.value, localMerges.value));
	/**
	 * Los contactos de la papelera que todavía están en el almacén, con cuándo se
	 * borraron, para la vista de la papelera. Los huérfanos —borrados en el
	 * servidor mientras estaban en la papelera— no entran acá. Ver `trashedView`.
	 */
	const trashedContacts = computed<TrashedContact[]>(() =>
		trashedView(contactos.value, trash.value)
	);
	/** Por la clave de cada tarjeta unida, sus miembros, para separarla y ver qué se juntó. */
	const mergedMembers = computed(() => merged.value.members);

	/**
	 * Lo de las libretas que se ven. La lista de categorías sale de acá y no de
	 * lo ya filtrado por categoría: así marcar una categoría no hace desaparecer
	 * a las demás de la barra.
	 */
	const afterBooks = computed(() => filterByBooks(merged.value.contacts, hiddenBooks.value));
	/** Las categorías que hay para filtrar, de las libretas que se ven. */
	const categories = computed(() => collectCategories(afterBooks.value, locale()));
	const afterCategories = computed(() =>
		filterByCategories(afterBooks.value, selectedCategories.value)
	);

	/**
	 * Los posibles repetidos entre lo que se ve. Se detecta sobre lo ya filtrado
	 * por libreta y categoría: proponer fusionar algo que está oculto confundiría.
	 * Es una propuesta —ver `findDuplicates`—, no una fusión: no toca nada.
	 */
	const duplicateGroups = computed(() => findDuplicates(afterCategories.value));
	/** Cuántas tarjetas caen en algún grupo, para el aviso discreto. */
	const duplicateCount = computed(() => countDuplicates(duplicateGroups.value));
	/** Mostrar sólo los posibles repetidos: un filtro del momento, apagado por defecto. */
	const onlyDuplicates = ref(false);
	const duplicateMembers = computed(
		() => new Set(duplicateGroups.value.flatMap((g) => g.contacts))
	);
	const afterDuplicates = computed(() =>
		onlyDuplicates.value
			? afterCategories.value.filter((c) => duplicateMembers.value.has(c))
			: afterCategories.value
	);
	/** Prende o apaga el filtro de posibles repetidos. */
	function toggleOnlyDuplicates() {
		onlyDuplicates.value = !onlyDuplicates.value;
	}

	/** El grupo de posibles repetidos que contiene a una tarjeta, o vacío. */
	function duplicateGroupOf(contact: Contact): Contact[] {
		return duplicateGroups.value.find((group) => group.contacts.includes(contact))?.contacts ?? [];
	}
	/** Si una tarjeta es el resultado de una fusión local. */
	function isMerged(contact: Contact): boolean {
		return mergedMembers.value.has(ownCardKey(contact));
	}
	/** Las tarjetas que se unieron en una tarjeta fusionada (vacío si no lo es). */
	function mergeMembersOf(contact: Contact): Contact[] {
		return mergedMembers.value.get(ownCardKey(contact)) ?? [];
	}
	/** Une un grupo de tarjetas en una fusión local y deja seleccionada la unida. */
	function mergeGroup(group: Contact[]) {
		const keys = group.map(ownCardKey).filter((key) => key.length > 0);
		if (keys.length < 2) return;
		localMerges.value = [...localMerges.value, keys];
		saveMerges(localMerges.value);
		elegido.value = merged.value.contacts.find((c) => ownCardKey(c) === keys[0]) ?? null;
	}
	/** Deshace la fusión local que incluye a esta tarjeta y vuelve a la original. */
	function unmerge(contact: Contact) {
		const key = ownCardKey(contact);
		localMerges.value = localMerges.value.filter((group) => !group.includes(key));
		saveMerges(localMerges.value);
		elegido.value = merged.value.contacts.find((c) => ownCardKey(c) === key) ?? null;
	}

	/** Ordenados con el comparador del idioma de la sesión. Ver `address-book.ts`. */
	const enOrden = computed(() => sortContacts(afterDuplicates.value, locale()));
	const visibles = computed(() => searchContacts(enOrden.value, consulta.value));

	/** Oculta o vuelve a mostrar una libreta, y recuerda la decisión. */
	function toggleBook(key: string) {
		const next = new Set(hiddenBooks.value);
		if (next.has(key)) {
			next.delete(key);
		} else {
			next.add(key);
		}
		hiddenBooks.value = next;
		saveHiddenBooks(next);
	}

	/** Agrega o saca una categoría del filtro. */
	function toggleCategory(category: string) {
		const next = new Set(selectedCategories.value);
		if (next.has(category)) {
			next.delete(category);
		} else {
			next.add(category);
		}
		selectedCategories.value = next;
	}

	/** Saca el filtro de categorías entero. */
	function clearCategories() {
		selectedCategories.value = new Set();
	}

	async function cargar() {
		const mio = ++vigente;
		cargando.value = true;
		// Los avisos se juntan acá, al empezar, y se publican al final. Vaciarlos
		// después de traer los datos borraría justo lo que esta carga acaba de
		// descubrir, y el aviso no llegaría a verse nunca.
		const nuevosAvisos: string[] = [];
		// Las cuentas que esta carga leyó de verdad, para la limpieza de huérfanos
		// de la papelera: sólo se suelta una marca cuando una lectura buena
		// confirma que el contacto ya no está.
		const leidasAhora = new Set<string>();
		// Si alguna cuenta chocó con el «no» del almacén. Se decide al final, para
		// que un relee con permiso ya concedido lo apague solo.
		let huboDenegacion = false;

		try {
			const conectadas = await invoke<Cuenta[]>('listar_cuentas');
			if (mio !== vigente) {
				return;
			}
			// Una respuesta que no es lista se toma como ninguna cuenta.
			cuentas.value = Array.isArray(conectadas) ? conectadas : [];

			const juntados: Contact[] = [];
			const librosPorCuenta: {
				accountId: string;
				accountName: string;
				books: Libreta[];
			}[] = [];
			for (const cuenta of cuentas.value) {
				if (cuenta.necesita_reconectarse) {
					// No se intenta: el servicio ya sabe que la credencial no
					// sirve, y pedirla sólo agrega un error técnico encima de un
					// aviso que ya dice qué hacer.
					continue;
				}
				try {
					const lectura = await invoke<LecturaDeCuenta>('contactos_de_la_cuenta', {
						accountId: cuenta.id,
					});
					// De qué cuenta es cada contacto lo pone la ventana: el
					// programa no lo manda, y hace falta para distinguir dos
					// libretas con el mismo id en dos cuentas. Ver `library-filter`.
					for (const contacto of lectura.contactos) {
						juntados.push({ ...contacto, account_id: cuenta.id });
					}
					librosPorCuenta.push({
						accountId: cuenta.id,
						accountName: cuenta.nombre,
						books: Array.isArray(lectura.libretas) ? lectura.libretas : [],
					});
					// La lectura de esta cuenta salió bien: lo que no esté en ella es
					// un huérfano de verdad, no un contacto que no se pudo leer.
					leidasAhora.add(cuenta.id);
					nuevosAvisos.push(...lectura.fallos);
				} catch (e) {
					// El «no» del almacén no es un aviso por cuenta: es el mismo
					// permiso para todas, así que se marca una vez y la vista
					// muestra el estado de «sin permiso» con su botón.
					if (isStorePermissionDenied(e)) {
						huboDenegacion = true;
						continue;
					}
					// Una cuenta que falla no puede vaciar la agenda de las
					// otras. Con el nombre adelante: «no se pudo leer» no le dice
					// a nadie cuál de sus dos cuentas está rota.
					nuevosAvisos.push(`${cuenta.nombre}: ${e}`);
				}
			}

			if (mio !== vigente) {
				return;
			}
			contactos.value = juntados;
			cuentasLeidas.value = leidasAhora;
			addressBooks.value = collectAddressBooks(librosPorCuenta);

			// El que estaba abierto se **reemplaza** por su versión nueva, no
			// se deja como estaba: si alguien le cambió el teléfono desde otro
			// dispositivo, la lista mostraría el nuevo y el panel de al lado el
			// viejo, sin nada que explique la diferencia.
			//
			// Y si ya no está, se cierra: dejarlo mostraría a alguien que se
			// borró como si siguiera en la agenda.
			if (elegido.value) {
				elegido.value = juntados.find((c) => c.url === elegido.value?.url) ?? null;
			}
		} catch (e) {
			if (mio !== vigente) {
				return;
			}
			// Que no esté el servicio de cuentas no es un fallo de esta ventana:
			// simplemente no hay contactos que mostrar.
			cuentas.value = [];
			contactos.value = [];
			cuentasLeidas.value = new Set();
			addressBooks.value = [];
			elegido.value = null;
			nuevosAvisos.push(String(e));
		} finally {
			if (mio === vigente) {
				avisos.value = nuevosAvisos;
				sinPermiso.value = huboDenegacion;
				cargando.value = false;
			}
		}
	}

	/**
	 * Vuelve a pedir el permiso del almacén y, si se pudo pedir, relee: al releer
	 * aparece el diálogo de `vasak-permissions`. Si la persona vuelve a decir que
	 * no, la agenda sigue en el estado de «sin permiso». Devuelve la marca del
	 * error cuando no se pudo **ni pedir** —el techo de uno por minuto, o un
	 * recurso ajeno—, para que la vista la traduzca; `null` cuando sí se pidió.
	 */
	async function pedirPermisoDeNuevo(): Promise<string | null> {
		try {
			await invoke('request_store_permission_again');
		} catch (e) {
			return String(e);
		}
		await cargar();
		return null;
	}

	/**
	 * Crea o edita un contacto en el almacén y relee.
	 *
	 * **Optimista + recarga** (#4): se le pide al almacén que guarde, y se
	 * relee enseguida; lo que el almacén sincronice después llega por su aviso
	 * de cambios (`CHANGED_EVENT`), que ya relee solo. El parche lo arma la
	 * ventana (`tools/contact-patch.ts`): `if_match` vacío crea, con un ETag
	 * edita. Devuelve el error crudo del comando si no se pudo —la vista lo
	 * traduce— o `null` si salió bien.
	 */
	async function saveContact(args: {
		accountId: string;
		addressBookId: string;
		payload: Record<string, unknown>;
		ifMatch: string;
	}): Promise<string | null> {
		try {
			await invoke<string>('save_contact', {
				accountId: args.accountId,
				addressBookId: args.addressBookId,
				payload: args.payload,
				ifMatch: args.ifMatch,
			});
		} catch (e) {
			return String(e);
		}
		await cargar();
		return null;
	}

	/**
	 * Crea varias tarjetas de una importación en una libreta (vasak-contacts#9),
	 * por el **mismo** camino de escritura que crea una a mano (`save_contact` →
	 * `put_contact`, #2): no hay un segundo camino de escritura.
	 *
	 * No relee tras cada una —serían decenas de recargas en una importación
	 * grande, y la lista parpadearía—: escribe todas con `if_match` vacío (crear)
	 * y relee **una sola vez** al final. Los parches los arma la ventana con
	 * `buildContactPatch(..., { mode: 'create' })` sobre cada tarjeta leída.
	 *
	 * Devuelve cuántas entraron, cuántas no, y la última marca de error cruda para
	 * que la vista la traduzca. Una que falla no corta a las demás: una tarjeta
	 * suelta con un dato que el almacén rechaza no debe abortar el resto de la
	 * importación.
	 */
	async function importContacts(
		accountId: string,
		addressBookId: string,
		payloads: Record<string, unknown>[]
	): Promise<{ ok: number; failed: number; lastError: string | null }> {
		let ok = 0;
		let failed = 0;
		let lastError: string | null = null;
		for (const payload of payloads) {
			try {
				await invoke<string>('save_contact', {
					accountId,
					addressBookId,
					payload,
					ifMatch: '',
				});
				ok++;
			} catch (e) {
				failed++;
				lastError = String(e);
			}
		}
		await cargar();
		return { ok, failed, lastError };
	}

	/** Guarda la papelera y la deja viva para esta sesión. Ver `trash.ts`. */
	function persistTrash(entries: typeof trash.value) {
		trash.value = entries;
		saveTrash(entries);
	}

	/**
	 * Manda un contacto a la papelera (vasak-contacts#9): un borrado **suave** y
	 * reversible. **No toca el almacén**, así que no se sincroniza nada al
	 * servidor —un borrado en CardDAV sería irreversible del otro lado—: sólo se
	 * marca su identidad como «en la papelera» y la lista lo esconde. Se restaura
	 * con `restoreFromTrash` o se purga de verdad con `purgeFromTrash`.
	 *
	 * Sin número local no hay un contacto del almacén que borrar: la lectura vino
	 * del servidor o es una sub-tarjeta de un recurso con varias. Devuelve
	 * `'no-store-id'` en ese caso, o `null` si entró a la papelera.
	 */
	function deleteContact(contacto: Contact): string | null {
		if (!contacto.store_id) {
			return 'no-store-id';
		}
		persistTrash(addToTrash(trash.value, contacto, Date.now()));
		// Si estaba abierto, se cierra: `activos` ya lo saca de la lista.
		if (elegido.value && trashKey(elegido.value) === trashKey(contacto)) {
			elegido.value = null;
		}
		return null;
	}

	/**
	 * Saca un contacto de la papelera y lo vuelve a mostrar. Como el borrado
	 * suave nunca tocó el almacén, el contacto sigue ahí intacto: restaurar es
	 * sólo dejar de esconderlo. No hay nada que escribir ni que releer.
	 */
	function restoreFromTrash(key: string) {
		persistTrash(removeFromTrash(trash.value, key));
	}

	/**
	 * Purga un contacto de la papelera: el borrado **de verdad**. Recién acá se
	 * llama a `delete_contact`, que saca el contacto del almacén y deja que la
	 * sincronización propague el borrado al servidor. Después se saca de la
	 * papelera y se relee. Si el contacto ya no estaba en el almacén —se borró en
	 * el servidor mientras estaba en la papelera—, no hay a quién borrar: sólo se
	 * suelta la entrada. Devuelve el error crudo si el borrado falló, o `null`.
	 */
	async function purgeFromTrash(contacto: Contact): Promise<string | null> {
		if (contacto.store_id) {
			try {
				await invoke('delete_contact', {
					accountId: contacto.account_id,
					contactId: contacto.store_id,
					ifMatch: contacto.etag,
				});
			} catch (e) {
				// No se pudo borrar: se deja la entrada en la papelera para
				// reintentar, y se avisa.
				return String(e);
			}
		}
		persistTrash(removeFromTrash(trash.value, trashKey(contacto)));
		await cargar();
		return null;
	}

	/** El contacto vivo de una clave, leído del almacén **ahora** (ETag fresco). */
	function vivoDe(key: string): Contact | undefined {
		return contactos.value.find((c) => trashKey(c) === key);
	}

	/**
	 * Si una entrada de la papelera es un huérfano de verdad: su contacto no está
	 * en el almacén **y** su cuenta se leyó bien en la última carga. Sin ese
	 * segundo control, una cuenta que no cargó —hay que reconectarla, o su lectura
	 * falló— haría pasar por huérfanos a todos sus contactos, y soltar su marca los
	 * haría reaparecer sin restaurar cuando la cuenta vuelva. No se suelta una
	 * marca sin una lectura buena que confirme que el contacto ya no está.
	 */
	function esHuerfano(entry: (typeof trash.value)[number]): boolean {
		return cuentasLeidas.value.has(entry.accountId) && vivoDe(entry.key) === undefined;
	}

	/**
	 * Purga sola las entradas que pasaron el plazo de la papelera
	 * (`TRASH_TTL_DAYS`) y limpia las huérfanas —contactos borrados en el servidor
	 * mientras estaban en la papelera—. Se corre al montar, después de la primera
	 * carga. Las expiradas que todavía están en el almacén se borran de verdad; las
	 * huérfanas (confirmadas por una lectura buena de su cuenta) sólo se sueltan.
	 */
	async function purgeExpired() {
		const expiradas = new Set(expiredKeys(trash.value, Date.now()));
		// A soltar sin borrar nada: huérfanas confirmadas (borradas en el servidor).
		const soltar = new Set(trash.value.filter(esHuerfano).map((e) => e.key));
		// A borrar de verdad: las expiradas que todavía están en el almacén.
		const aBorrar = trash.value.filter((e) => expiradas.has(e.key) && vivoDe(e.key));
		let huboBorradoReal = false;
		for (const entry of aBorrar) {
			const vivo = vivoDe(entry.key);
			if (!vivo?.store_id) continue;
			try {
				await invoke('delete_contact', {
					accountId: vivo.account_id,
					contactId: vivo.store_id,
					ifMatch: vivo.etag,
				});
				soltar.add(entry.key);
				huboBorradoReal = true;
			} catch {
				// No se pudo borrar una: se deja en la papelera y se reintenta la
				// próxima vez; no corta a las demás.
			}
		}
		if (soltar.size === 0) {
			return;
		}
		persistTrash(trash.value.filter((entry) => !soltar.has(entry.key)));
		if (huboBorradoReal) {
			await cargar();
		}
	}

	/**
	 * Vacía la papelera: purga **todo** lo que hay, sin esperar al plazo. Los que
	 * todavía están en el almacén se borran de verdad (y la sync propaga el borrado
	 * al servidor); los huérfanos confirmados sólo se sueltan. Una entrada cuyo
	 * borrado falla se deja para reintentar. Devuelve el último error, o `null`.
	 *
	 * Trabaja contra el estado **actual** de la papelera, no contra una copia del
	 * principio: si durante un borrado la persona restaura o borra otro contacto
	 * —o el almacén relee—, lo que cambió no se pisa. Una entrada que ya no está en
	 * la papelera cuando le toca el turno se saltea; sólo se sueltan las que se
	 * procesaron.
	 */
	async function emptyTrash(): Promise<string | null> {
		const objetivo = [...trash.value];
		const procesadas = new Set<string>();
		let huboBorradoReal = false;
		let ultimoError: string | null = null;
		for (const entry of objetivo) {
			// Restaurada, purgada o re-borrada mientras esperábamos: no se toca.
			if (!trash.value.some((e) => e.key === entry.key)) {
				continue;
			}
			const vivo = vivoDe(entry.key);
			if (vivo?.store_id) {
				try {
					await invoke('delete_contact', {
						accountId: vivo.account_id,
						contactId: vivo.store_id,
						ifMatch: vivo.etag,
					});
					procesadas.add(entry.key);
					huboBorradoReal = true;
				} catch (e) {
					ultimoError = String(e); // falló: se deja para reintentar
				}
			} else if (esHuerfano(entry)) {
				// Borrado en el servidor y confirmado por una lectura buena: se
				// suelta sin borrar nada. Un contacto ausente de una cuenta que no se
				// leyó se deja, por si vuelve.
				procesadas.add(entry.key);
			}
		}
		persistTrash(trash.value.filter((entry) => !procesadas.has(entry.key)));
		if (huboBorradoReal) {
			await cargar();
		}
		return ultimoError;
	}

	/**
	 * Trae la comparación de un contacto en conflicto: la versión local y la del
	 * servidor, para la vista «mantener la mía / tomar la del servidor». Lanza con
	 * el error crudo del comando si no se pudo —la vista lo traduce—.
	 */
	async function getConflict(contacto: Contact): Promise<ConflictDetail> {
		return invoke<ConflictDetail>('get_contact_conflict', {
			accountId: contacto.account_id,
			id: contacto.store_id,
		});
	}

	/**
	 * Resuelve el conflicto de un contacto y relee: `keep_local` deja el cambio
	 * local, `take_server` toma la versión del servidor. Lo que sincronice el
	 * almacén después llega por su aviso de cambios, que ya relee solo. Devuelve
	 * el error crudo si no se pudo —la vista lo traduce— o `null` si salió bien.
	 */
	async function resolveConflict(
		contacto: Contact,
		choice: ConflictChoice
	): Promise<string | null> {
		try {
			await invoke('resolve_contact_conflict', {
				accountId: contacto.account_id,
				id: contacto.store_id,
				choice,
			});
		} catch (e) {
			return String(e);
		}
		await cargar();
		return null;
	}

	/** El estado de la sincronización de cada cuenta, del almacén. */
	const syncStatuses = ref<AccountSyncStatus[]>([]);
	/** Las cuentas a las que el último «Actualizar» no les pudo pedir una vuelta. */
	const refreshFailures = ref<SyncRequestFailure[]>([]);

	/**
	 * Lee el estado de la sincronización. Si no se puede, se deja el que había:
	 * no saber el estado no es un error que haya que mostrar encima de la agenda.
	 */
	async function loadSyncStatus() {
		try {
			syncStatuses.value = await syncStatus('contacts');
		} catch (e) {
			console.error('no se pudo leer el estado de la sincronización', e);
		}
	}

	/**
	 * El botón «Actualizar»: le pide al sincronizador que traiga ya lo nuevo de
	 * cada cuenta, y relee lo que hay mientras tanto. Lo que llegue después se
	 * avisa con el aviso de cambios del almacén.
	 */
	async function refresh() {
		// Las que hay que reconectar no: el sincronizador no puede con ellas
		// hasta que la persona lo haga desde Configuración.
		const accountIds = cuentas.value.filter((c) => !c.necesita_reconectarse).map((c) => c.id);
		try {
			refreshFailures.value = await requestSync(accountIds);
		} catch (e) {
			console.error('no se pudo pedir una vuelta al sincronizador', e);
			refreshFailures.value = accountIds.map((account_id) => ({
				account_id,
				reason: 'unavailable' as const,
			}));
		}
		await Promise.all([loadSyncStatus(), cargar()]);
	}

	// Lo nuevo que trae el sincronizador en segundo plano: se relee la agenda.
	// Sin preguntar a intervalos.
	let dejarDeEscuchar: UnlistenFn | null = null;
	let descartado = false;
	onStoreChanged(() => {
		void cargar();
	})
		.then((cancelar) => {
			// La ventana se puede cerrar antes de que esto termine de engancharse.
			if (descartado) {
				cancelar();
				return;
			}
			dejarDeEscuchar = cancelar;
		})
		.catch((e) => {
			// Sin el aviso queda el botón de actualizar: se pierde enterarse solo.
			console.error('no se pudo escuchar al almacén de contactos', e);
		});
	// El estado de la sincronización, cada vez que cambia. Un «se pidió hace un
	// momento» deja de valer en cuanto hay una vuelta en marcha.
	let stopWatchingStatus: UnlistenFn | null = null;
	void loadSyncStatus();
	onSyncStatus(() => {
		refreshFailures.value = refreshFailures.value.filter((f) => f.reason !== 'too_soon');
		void loadSyncStatus();
	})
		.then((cancelar) => {
			if (descartado) {
				cancelar();
				return;
			}
			stopWatchingStatus = cancelar;
		})
		.catch((e) => {
			console.error('no se pudo escuchar el estado de la sincronización', e);
		});

	onScopeDispose(() => {
		descartado = true;
		stopWatchingStatus?.();
		dejarDeEscuchar?.();
	});

	function elegir(contacto: Contact) {
		elegido.value = contacto;
	}

	/**
	 * La clave con que se deduplica un contacto contra lo que ya está en la
	 * agenda. El almacén entrega `url` como `store:{cuenta}:{href}` (ver
	 * `store::identity`), pero la búsqueda en el servidor lo entrega con el `href`
	 * pelado (ver `Contact.url`). Para que un contacto del almacén y su copia del
	 * servidor se reconozcan como el mismo, a lo del servidor se le antepone su
	 * cuenta, igual que hace el almacén. Dos cuentas con el mismo `href` quedan
	 * distintas, que es lo correcto: son contactos de cuentas distintas.
	 */
	function claveDeDedup(c: Contact): string {
		return c.from_server ? `store:${c.account_id}:${c.url}` : c.url;
	}

	/** Mientras una búsqueda en el servidor está en vuelo, para el estado del botón. */
	const buscandoEnServidor = ref(false);

	/**
	 * Busca en el servidor (CardDAV) lo que la búsqueda local no encontró: para
	 * las libretas grandes de empresa, que no se bajan enteras (vasak-contacts#7,
	 * punto 3). El filtro lo hace el servidor con `addressbook-query`; el comando
	 * `buscar_en_servidor` es por cuenta y recorre todas sus libretas.
	 *
	 * Lo que vuelve se **suma** a la agenda con la marca `from_server` —para la
	 * insignia «del servidor»— y deduplicado por `url`, así no se dobla lo que ya
	 * estaba bajado. Es efímero: la próxima recarga del almacén (`cargar`) lo
	 * reemplaza y se va, que es lo esperado. Una cuenta que falla no corta a las
	 * demás, como en `cargar`; su motivo se suma a los avisos.
	 *
	 * Sin algo que buscar no hace nada: igual que el comando, no le pega a la red.
	 */
	async function buscarEnServidor() {
		// El término se fija **una vez**, antes del primer `await`: si la persona
		// sigue escribiendo mientras una cuenta está en vuelo, la siguiente no
		// puede terminar buscando otra cosa (buscaría «Zoe» en la cuenta 2 una
		// búsqueda que arrancó por «Ana», y los Ana de la cuenta 2 se perderían).
		const query = consulta.value;
		if (query.trim().length === 0) {
			return;
		}
		buscandoEnServidor.value = true;
		const nuevosAvisos: string[] = [];
		// Lo ya presente, para no doblarlo; se va llenando con lo que se agrega
		// para que dos cuentas no metan la misma tarjeta dos veces.
		const vistos = new Set(contactos.value.map(claveDeDedup));
		const aAgregar: Contact[] = [];
		try {
			for (const cuenta of cuentas.value) {
				if (cuenta.necesita_reconectarse) {
					continue;
				}
				try {
					const lectura = await invoke<LecturaDeCuenta>('buscar_en_servidor', {
						accountId: cuenta.id,
						query,
					});
					for (const contacto of lectura.contactos) {
						// Contra la forma del almacén —ver `claveDeDedup`—: lo del
						// servidor llega con el `href` pelado y el almacén lo guarda
						// como `store:{cuenta}:{href}`, así que comparar los `url`
						// crudos nunca reconocería a un contacto ya bajado.
						const clave = `store:${cuenta.id}:${contacto.url}`;
						if (vistos.has(clave)) {
							continue;
						}
						vistos.add(clave);
						// La cuenta la pone la ventana, como en `cargar`; la marca de
						// origen es para la insignia de la lista. El `url` queda con el
						// `href` pelado, como lo entrega el servidor (ver `Contact.url`).
						aAgregar.push({ ...contacto, account_id: cuenta.id, from_server: true });
					}
					nuevosAvisos.push(...lectura.fallos);
				} catch (e) {
					nuevosAvisos.push(`${cuenta.nombre}: ${e}`);
				}
			}
			if (aAgregar.length > 0) {
				contactos.value = [...contactos.value, ...aAgregar];
			}
			if (nuevosAvisos.length > 0) {
				avisos.value = [...avisos.value, ...nuevosAvisos];
			}
		} finally {
			buscandoEnServidor.value = false;
		}
	}

	return {
		cuentas,
		contactos,
		contactosActivos: activos,
		visibles,
		elegido,
		consulta,
		cargando,
		avisos,
		sinPermiso,
		buscandoEnServidor,
		buscarEnServidor,
		cargar,
		refresh,
		pedirPermisoDeNuevo,
		saveContact,
		importContacts,
		deleteContact,
		trashedContacts,
		restoreFromTrash,
		purgeFromTrash,
		emptyTrash,
		purgeExpired,
		getConflict,
		resolveConflict,
		syncStatuses,
		refreshFailures,
		elegir,
		addressBooks,
		hiddenBooks,
		categories,
		selectedCategories,
		toggleBook,
		toggleCategory,
		clearCategories,
		duplicateCount,
		onlyDuplicates,
		toggleOnlyDuplicates,
		duplicateGroupOf,
		isMerged,
		mergeMembersOf,
		mergeGroup,
		unmerge,
	};
}
