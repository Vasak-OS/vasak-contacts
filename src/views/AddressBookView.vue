<script lang="ts" setup>
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/plugin-dialog';
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import {
	ActionButton,
	AlertMessage,
	BarSearch,
	EmptyState,
	RevealTransition,
	ThemeIcon,
} from '@vasakgroup/vue-libvasak';
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import AccountsPanel from '@/components/contacts/AccountsPanel.vue';
import ConflictDialog from '@/components/contacts/ConflictDialog.vue';
import ContactDetail from '@/components/contacts/ContactDetail.vue';
import ContactForm from '@/components/contacts/ContactForm.vue';
import ContactList from '@/components/contacts/ContactList.vue';
import CsvImportDialog from '@/components/contacts/CsvImportDialog.vue';
import ImportDialog from '@/components/contacts/ImportDialog.vue';
import OwnCardDialog from '@/components/contacts/OwnCardDialog.vue';
import QrDialog from '@/components/contacts/QrDialog.vue';
import ScanDialog from '@/components/contacts/ScanDialog.vue';
import TrashDialog from '@/components/contacts/TrashDialog.vue';
import { useAgenda } from '@/composables/use-agenda';
import { useNarrowRow } from '@/composables/use-narrow-row';
import { useOwnCard } from '@/composables/use-own-card';
import WindowAppLayout from '@/layouts/WindowAppLayout.vue';
import type { Contact } from '@/tools/address-book';
import { buildContactPatch, type ContactFormState } from '@/tools/contact-patch';
import { contactsToCsv } from '@/tools/csv';
import { formStateFromContact } from '@/tools/import-vcf';
import { claveSegunCantidad, interpolar } from '@/tools/interpolar';
import { type Pane, paneClass } from '@/tools/narrow-layout';
import { isStorePermissionDenied, reaskNoticeKey } from '@/tools/store-permission';

const { t, locale } = useI18n();
const {
	cuentas,
	contactos,
	contactosActivos,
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
	elegir,
	syncStatuses,
	refreshFailures,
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
	mergeMembersOf,
	mergeGroup,
	unmerge,
} = useAgenda(() => locale.value);

/**
 * La tarjeta propia y el código QR (vasak-contacts#10). `qrContact` es de quién
 * es el código que se muestra: la ficha que se está mirando, o la tarjeta
 * propia con «mi QR».
 */
const own = useOwnCard(
	() => contactos.value,
	() => cuentas.value.map((cuenta) => cuenta.id)
);
const qrOpen = ref(false);
const qrContact = ref<Contact | null>(null);
const ownOpen = ref(false);
const ownLooking = ref(false);
const ownProposal = ref<Contact | null>(null);

function openQr(contact: Contact) {
	qrContact.value = contact;
	qrOpen.value = true;
}

/**
 * «Mi QR»: con la tarjeta propia marcada, su código. Sin marcar, se le pregunta
 * al servidor cuál es y la persona lo confirma; si no lo dice, el diálogo explica
 * que se marca desde la ficha («Este soy yo»).
 */
async function showMyQr() {
	if (own.ownCard.value) {
		openQr(own.ownCard.value);
		return;
	}
	ownProposal.value = null;
	ownLooking.value = true;
	ownOpen.value = true;
	try {
		ownProposal.value = await own.propose();
	} finally {
		ownLooking.value = false;
	}
}

function confirmOwnProposal() {
	const proposal = ownProposal.value;
	ownOpen.value = false;
	if (proposal) {
		own.mark(proposal);
		openQr(proposal);
	}
}

/**
 * El formulario de crear o editar. `editing` es el contacto que se edita, o
 * `null` para crear uno nuevo. `saving` desactiva los botones mientras el
 * almacén guarda, y `formError` muestra en el formulario por qué no se pudo.
 */
const formOpen = ref(false);
const editing = ref<Contact | null>(null);
const saving = ref(false);
const formError = ref('');

/**
 * Leer un contacto de un código QR (vasak-contacts#10). El lector escanea con la
 * cámara o lee una imagen elegida; `scanPrefill` es la tarjeta que trajo, con la
 * que se abre el formulario para revisar y guardar como nueva.
 */
const scanOpen = ref(false);
const scanPrefill = ref<Contact | null>(null);

function openScan() {
	scanOpen.value = true;
}

/** Con la tarjeta leída, se abre el formulario de crear, precargado con ella. */
function onScanned(contact: Contact) {
	editing.value = null;
	scanPrefill.value = contact;
	formError.value = '';
	formOpen.value = true;
}

/** El error de borrar, cuando no se pudo; se muestra como un aviso y se cierra. */
const actionNotice = ref('');

/**
 * La comparación de un conflicto. `conflictContact` es el contacto que se está
 * resolviendo; el diálogo trae la comparación y resuelve con `useAgenda`.
 */
const conflictOpen = ref(false);
const conflictContact = ref<Contact | null>(null);

function openConflict(contact: Contact) {
	conflictContact.value = contact;
	conflictOpen.value = true;
}

/** Traduce el error de un comando de escritura para mostrarlo. */
function writeErrorText(error: string): string {
	return isStorePermissionDenied(error) ? t('form.denied') : t('form.error');
}

function openNew() {
	editing.value = null;
	scanPrefill.value = null;
	formError.value = '';
	formOpen.value = true;
}

function openEdit(contact: Contact) {
	editing.value = contact;
	formError.value = '';
	formOpen.value = true;
}

/** Guarda lo que armó el formulario; si salió bien, lo cierra. */
async function submitForm(payload: {
	accountId: string;
	addressBookId: string;
	payload: Record<string, unknown>;
	ifMatch: string;
}) {
	if (saving.value) {
		return;
	}
	saving.value = true;
	formError.value = '';
	try {
		const error = await saveContact(payload);
		if (error) {
			formError.value = writeErrorText(error);
			return;
		}
		formOpen.value = false;
	} finally {
		saving.value = false;
	}
}

/**
 * Manda un contacto a la papelera, ya confirmado. Es un borrado **suave** y
 * reversible: se restaura o se purga desde la papelera. `deleteContact` no toca
 * el almacén, así que no puede fallar más que por no tener un contacto del
 * almacén que esconder (`no-store-id`).
 */
function removeContact(contact: Contact) {
	const error = deleteContact(contact);
	actionNotice.value = error ? writeErrorText(error) : '';
}

/** El diálogo de la papelera (vasak-contacts#9). */
const trashOpen = ref(false);
/**
 * Mientras una purga o un vaciado de la papelera está en curso. Desactiva las
 * acciones del diálogo (ver su prop `busy`): con un borrado real en vuelo,
 * restaurar otro contacto cuya purga ya salió lo perdería igual. Se prende antes
 * del primer `await` —el `emit` del diálogo llama a estos manejadores en el acto—,
 * así no queda ni un instante en el que se pueda restaurar durante la operación.
 */
const trashBusy = ref(false);

function openTrash() {
	trashOpen.value = true;
}

/** Restaura un contacto de la papelera: vuelve a la agenda intacto. */
function onRestore(key: string) {
	restoreFromTrash(key);
}

/** Purga un contacto de la papelera (borrado real); si no se pudo, lo dice. */
async function onPurge(contact: Contact) {
	trashBusy.value = true;
	try {
		const error = await purgeFromTrash(contact);
		actionNotice.value = error ? writeErrorText(error) : '';
	} finally {
		trashBusy.value = false;
	}
}

/** Vacía la papelera (purga todo); si alguno no se pudo, lo dice. */
async function onEmptyTrash() {
	trashBusy.value = true;
	try {
		const error = await emptyTrash();
		actionNotice.value = error ? writeErrorText(error) : '';
	} finally {
		trashBusy.value = false;
	}
}

/** Mientras se exporta: desactiva el botón para no abrir dos diálogos. */
const exporting = ref(false);
/**
 * Exporta a CSV lo que se está viendo —respeta los filtros y la búsqueda—. La
 * ruta la elige la persona en el diálogo del sistema; si cancela, no pasa nada.
 * El archivo lo escribe el programa (`exportar_csv`), no la ventana.
 */
async function exportarCsv() {
	if (exporting.value || visibles.value.length === 0) {
		return;
	}
	exporting.value = true;
	actionNotice.value = '';
	try {
		// El CSV se arma ANTES de abrir el diálogo: mientras `save()` espera, una
		// recarga del almacén (`onStoreChanged` → `cargar()`) puede reasignar
		// `contactos` y dejar `visibles` vacío, y entonces se exportaría una
		// agenda vacía sobre el archivo elegido.
		const csv = contactsToCsv(visibles.value);
		const ruta = await save({
			defaultPath: 'contactos.csv',
			filters: [{ name: 'CSV', extensions: ['csv'] }],
		});
		if (!ruta) {
			return;
		}
		await invoke('exportar_csv', { ruta, csv });
	} catch (e) {
		actionNotice.value = interpolar(t('exportar.error'), String(e));
	} finally {
		exporting.value = false;
	}
}

/**
 * Las cuentas que tienen contactos guardados en el almacén: lo que se puede
 * respaldar en vCard. Se mira lo **guardado**, no lo que se ve: el respaldo lee
 * las tarjetas crudas de la cuenta entera, así que una cuenta cuyos contactos
 * están todos en la papelera —o todos filtrados por la búsqueda— igual se puede y
 * se debe respaldar; esconder una cuenta de su propio respaldo justo por tener
 * todo en la papelera dejaría sin copia a contactos que siguen existiendo. Los
 * resultados efímeros de la búsqueda en el servidor (`from_server`) no cuentan: no
 * hay nada guardado que respaldar por ellos.
 */
const cuentasRespaldables = computed(() => [
	...new Set(contactos.value.filter((c) => !c.from_server).map((c) => c.account_id)),
]);

/** El texto, en el idioma de la sesión, para una marca de error del respaldo. */
function mensajeExportVcf(marca: string): string {
	return marca === 'export-no-contacts'
		? t('exportar.sinContactos')
		: marca === 'export-too-large'
			? t('exportar.demasiado')
			: interpolar(t('exportar.error'), marca);
}

/**
 * Exporta a vCard (`exportar_vcf`). A diferencia del CSV no sale «lo que se ve»:
 * el programa lee las tarjetas crudas del almacén, por cuenta. Se exporta cada
 * cuenta con contactos guardados (`cuentasRespaldables`, casi siempre una), con su
 * diálogo, y con `addressBookId` vacío = toda la cuenta.
 *
 * Cada cuenta es **independiente**: cancelar el diálogo de una, o que el programa
 * la rechace (p. ej. `export-too-large`), saltea sólo esa cuenta y sigue con las
 * demás. Sin esto, una cuenta primera que fallaba o se cancelaba dejaba sin
 * respaldo a las que venían atrás, y no había forma de respaldar una salteando
 * otra. Los motivos de las que fallaron se juntan en un solo aviso al final.
 */
async function exportarVcf() {
	const accountIds = cuentasRespaldables.value;
	if (exporting.value || accountIds.length === 0) {
		return;
	}
	const varias = accountIds.length > 1;
	exporting.value = true;
	actionNotice.value = '';
	const errores: string[] = [];
	try {
		for (const accountId of accountIds) {
			// Con varias cuentas, cada diálogo propone un nombre propio para que no
			// se pisen entre sí; el nombre se limpia de lo que un archivo no admite.
			const nombre = cuentas.value.find((cuenta) => cuenta.id === accountId)?.nombre ?? accountId;
			const seguro = nombre.replace(/[^\p{L}\p{N}._@-]+/gu, '_').slice(0, 60);
			try {
				const ruta = await save({
					title: varias ? nombre : undefined,
					defaultPath: varias ? `contactos-${seguro}.vcf` : 'contactos.vcf',
					filters: [{ name: 'vCard', extensions: ['vcf'] }],
				});
				// Cancelar este diálogo saltea sólo esta cuenta, no corta el resto: así
				// se puede respaldar una cuenta y saltear otra.
				if (!ruta) {
					continue;
				}
				await invoke('exportar_vcf', { ruta, accountId, addressBookId: '' });
			} catch (e) {
				// Una cuenta que falla no corta a las demás; con varias, se dice cuál.
				const texto = mensajeExportVcf(String(e));
				errores.push(varias ? `${nombre}: ${texto}` : texto);
			}
		}
	} finally {
		exporting.value = false;
	}
	if (errores.length > 0) {
		actionNotice.value = errores.join(' · ');
	}
}

/** El diálogo de importar un `.vcf` (vasak-contacts#9). */
const importOpen = ref(false);
/** Mientras se escriben las tarjetas importadas: desactiva el botón del diálogo. */
const importando = ref(false);

/** El `.vcf` que se está mostrando en la vista previa; `null` en una apertura normal. */
const incomingPath = ref<string | null>(null);
/**
 * Los `.vcf` que llegaron por argumento y todavía no se abrieron.
 *
 * Hay una cola y no una sola ruta porque pueden amontonarse: el arranque puede
 * traer varias a la vez (`a.vcf b.vcf`), puede llegar otra mientras se está
 * importando una, o mientras todavía no hay libretas donde importar (el permiso
 * del almacén recién concedido). En cualquiera de esos casos la ruta espera su
 * turno en vez de perderse o de pisar la que está abierta.
 */
const incomingQueue = ref<string[]>([]);
let unlistenOpenVcf: UnlistenFn | null = null;

/**
 * Suma rutas entrantes a la cola —sin repetir la que ya está en la cola o
 * abierta— y abre la próxima si se puede. Que una ruta entre por el evento
 * `abrir-vcf` y también por `rutas_de_apertura` no la abre dos veces.
 */
function encolarRutas(rutas: readonly (string | undefined)[]) {
	for (const ruta of rutas) {
		if (ruta && ruta !== incomingPath.value && !incomingQueue.value.includes(ruta)) {
			incomingQueue.value.push(ruta);
		}
	}
	abrirSiguienteImport();
}

/**
 * Abre la vista previa para la próxima ruta de la cola, si hay dónde importar y
 * el diálogo está libre. Si no, la cola espera: la vuelven a mirar el cierre del
 * diálogo, el fin de una importación y la aparición de libretas.
 */
function abrirSiguienteImport() {
	if (importOpen.value || importando.value || addressBooks.value.length === 0) {
		return;
	}
	const ruta = incomingQueue.value.shift();
	if (!ruta) {
		return;
	}
	incomingPath.value = ruta;
	importOpen.value = true;
}

// Al cerrar el diálogo se olvida la ruta —abrirlo por el botón no relee la
// vieja— y se mira la cola: un `.vcf` que esperaba su turno se abre ahora.
watch(importOpen, (abierto) => {
	if (!abierto) {
		incomingPath.value = null;
		abrirSiguienteImport();
	}
});

// Al terminar una importación (deja de escribir) y cuando aparecen libretas
// —permiso del almacén recién concedido—, se reintenta la cola.
watch(importando, (escribiendo) => {
	if (!escribiendo) {
		abrirSiguienteImport();
	}
});
watch(
	() => addressBooks.value.length,
	() => abrirSiguienteImport()
);

/** Abre el diálogo de importar. Sólo si hay una libreta donde poner lo leído. */
function openImport() {
	importOpen.value = true;
}

/**
 * Escribe las tarjetas elegidas en la importación, por el mismo camino que crea
 * un contacto a mano (`save_contact`, #2): cada tarjeta leída se pasa a un parche
 * de creación (`buildContactPatch` sobre `formStateFromContact`) y se manda. Al
 * terminar cierra el diálogo y deja el resultado en el aviso de la barra —cuántas
 * entraron, y cuántas no si alguna falló—; `importContacts` ya releyó la agenda.
 */
async function submitImport(value: {
	accountId: string;
	addressBookId: string;
	contacts: Contact[];
}) {
	if (importando.value) {
		return;
	}
	importando.value = true;
	actionNotice.value = '';
	try {
		const payloads = value.contacts.map((contact) =>
			buildContactPatch(formStateFromContact(contact), { mode: 'create' })
		);
		const { ok, failed, lastError } = await importContacts(
			value.accountId,
			value.addressBookId,
			payloads
		);
		if (failed > 0) {
			actionNotice.value = interpolar(t('importar.conFallos'), String(ok), String(failed));
			// El último motivo crudo, por si ayuda a entender qué rechazó el almacén.
			if (lastError) {
				console.error('no se pudieron importar algunas tarjetas', lastError);
			}
		} else {
			actionNotice.value = interpolar(t('importar.hechas'), String(ok));
		}
		importOpen.value = false;
	} catch (e) {
		actionNotice.value = interpolar(t('importar.error'), String(e));
	} finally {
		importando.value = false;
	}
}

/** El diálogo de importar un CSV (vasak-contacts#9). */
const csvOpen = ref(false);
/** Mientras se escriben las tarjetas importadas del CSV. */
const csvImportando = ref(false);

/** Abre el diálogo de importar un CSV. */
function openCsvImport() {
	csvOpen.value = true;
}

/**
 * Escribe los contactos mapeados del CSV, por el mismo camino que crea un
 * contacto a mano (`save_contact`, #2): el diálogo ya pasó cada fila a un estado
 * de formulario según el mapeo de columnas, y acá se arma el parche de creación
 * de cada uno. Deja el resultado en el aviso de la barra; `importContacts` ya
 * releyó.
 */
async function submitCsvImport(value: {
	accountId: string;
	addressBookId: string;
	states: ContactFormState[];
}) {
	if (csvImportando.value) {
		return;
	}
	csvImportando.value = true;
	actionNotice.value = '';
	try {
		const payloads = value.states.map((state) => buildContactPatch(state, { mode: 'create' }));
		const { ok, failed, lastError } = await importContacts(
			value.accountId,
			value.addressBookId,
			payloads
		);
		if (failed > 0) {
			actionNotice.value = interpolar(t('importar.conFallos'), String(ok), String(failed));
			if (lastError) {
				console.error('no se pudieron importar algunas filas del CSV', lastError);
			}
		} else {
			actionNotice.value = interpolar(t('importar.hechas'), String(ok));
		}
		csvOpen.value = false;
	} catch (e) {
		actionNotice.value = interpolar(t('importar.error'), String(e));
	} finally {
		csvImportando.value = false;
	}
}

/**
 * El botón de «volver a pedir el permiso»: mientras pide se desactiva —no es
 * instantáneo y dos clics seguidos chocan con el techo de uno por minuto— y, si
 * no se pudo ni pedir, deja debajo el motivo traducido (el techo, o un recurso
 * ajeno). Si se pudo pedir, `pedirPermisoDeNuevo` ya releyó: o aparece la agenda,
 * o vuelve el mismo estado porque la persona dijo que no de nuevo.
 */
const pidiendoPermiso = ref(false);
const avisoPermiso = ref('');
async function reclamarPermiso() {
	if (pidiendoPermiso.value) {
		return;
	}
	avisoPermiso.value = '';
	pidiendoPermiso.value = true;
	try {
		const error = await pedirPermisoDeNuevo();
		avisoPermiso.value = error ? t(reaskNoticeKey(error)) : '';
	} finally {
		pidiendoPermiso.value = false;
	}
}

const countLabel = computed(() =>
	interpolar(t(claveSegunCantidad('lista.cuantos', visibles.value.length)), visibles.value.length)
);

/**
 * La columna que se mira con la ventana angosta (`tools/narrow-layout.ts`).
 * Se arranca por la lista, que es lo que se viene a buscar; las cuentas
 * quedan un paso atrás.
 */
const pane = ref<Pane>('list');

/**
 * Si la fila está angosta, para lo que no alcanza con las clases: la barra no
 * está adentro de la fila. Ahí el buscador se pliega en la lupa —un campo de 70
 * px se cortaba en «Bu»— y la cuenta de contactos baja a la lista, donde entra.
 */
const layout = useTemplateRef<InstanceType<typeof WindowAppLayout>>('layout');
const { narrow } = useNarrowRow(() => layout.value?.row);

/**
 * Pasa a otra columna y le lleva el foco a su botón de ir o volver: la que se
 * deja se oculta, y un foco en algo oculto se pierde. Con la ventana ancha ese
 * botón no se muestra y el foco se queda donde estaba.
 */
async function go(next: Pane) {
	pane.value = next;
	await nextTick();
	const target = document.querySelector<HTMLElement>(`[data-pane="${next}"] [data-nav]`);
	target?.focus();
}

/**
 * Buscar es mirar la lista: con la ventana angosta, escribir en el buscador
 * desde la ficha o desde las cuentas dejaba los resultados ocultos detrás de
 * la columna que se estaba viendo. Sin mover el foco, que está en el campo y
 * ahí se sigue escribiendo. Con la ventana ancha no se nota.
 */
watch(consulta, () => {
	pane.value = 'list';
});

/** Elegir a alguien es, además, ir a su ficha. */
function select(contact: Contact) {
	elegir(contact);
	void go('detail');
}

onMounted(async () => {
	await cargar();
	// Purga sola lo que pasó el plazo de la papelera y limpia los huérfanos, una
	// vez que ya se sabe qué contactos siguen en el almacén.
	await purgeExpired();
	// El oyente se registra **antes** de drenar las del arranque: una 2ª
	// invocación que llegue entremedio no se pierde. Si se drenara primero, un
	// `abrir-vcf` emitido entre el drenaje y este `listen` no tendría quién lo
	// escuche (el backend ya lo emitió), y `encolarRutas` deduplica si una ruta
	// entra por los dos caminos.
	unlistenOpenVcf = await listen<string[]>('abrir-vcf', (event) => {
		encolarRutas(event.payload ?? []);
	});
	// El `?? []` no es de más: el `.catch` cubre un `invoke` que rechaza —el
	// comando sin registrar—, pero no uno que resuelva sin un arreglo. El backend
	// siempre devuelve una lista, así que esto es el cinturón por si eso cambia:
	// sin él, recorrer `rutas` sobre un `undefined` tira y el montaje se corta.
	const rutas = (await invoke<string[]>('rutas_de_apertura').catch(() => [] as string[])) ?? [];
	encolarRutas(rutas);
});

onUnmounted(() => {
	unlistenOpenVcf?.();
});
</script>

<template>
  <WindowAppLayout ref="layout">
    <!-- El icono de la aplicación, a la izquierda de todo, como en el resto
         del escritorio. Reemplaza al título escrito: el nombre de la ventana ya
         lo dice el icono, y el renglón que ocupaba era el que empujaba al
         buscador a un costado.

         Va en `identidad` y no en el contenido de la barra: es la única zona
         que no se desplaza con el resto cuando la barra queda a un costado. -->
    <template #identidad>
      <!-- A color y no monocromo: es la identidad de la ventana, como en el
           resto del escritorio.

           `contacts` y no `x-office-address-book`, que es el nombre más obvio:
           ese otro existe **también** como icono de tipo de archivo, y el tema
           resolvía el de `mimes/` — una hoja con una arroba, que no es la
           aplicación. Éste está sólo en `apps/`, así que no hay qué desempatar. -->
      <ThemeIcon name="contacts" :size="24" :alt="t('app.nombre')" />
    </template>

    <!-- El estado y el botón de actualizar, junto a los botones de la ventana,
         que es donde están en el resto de las aplicaciones. El hueco que los
         empujaba hasta ahí —un `span` con `flex-1`— lo pone la barra sola. -->
    <template #acciones>
      <!-- El estado de carga se dice, no se insinúa con un icono girando: sin
           esto, un servidor lento y una agenda vacía se ven igual. -->
      <span v-if="cargando" class="text-tx-muted text-xs" role="status">
        {{ t('lista.cargando') }}
      </span>
      <!-- Crear un contacto. Sólo si hay una libreta donde ponerlo —sin cuentas
           conectadas no hay dónde—, y nunca mientras el almacén está negado. -->
      <ActionButton
        v-if="!sinPermiso && addressBooks.length > 0"
        variant="ghost"
        label=""
        icon="contact-new"
        :icon-alt="t('form.newTitle')"
        :title="t('form.newTitle')"
        @click="openNew()" />
      <!-- Exportar a CSV lo que se está viendo. Sólo si hay algo que exportar. -->
      <ActionButton
        v-if="!sinPermiso && visibles.length > 0"
        variant="ghost"
        label=""
        icon="document-save"
        :loading="exporting"
        :icon-alt="t('exportar.csv')"
        :title="t('exportar.csv')"
        v-bind="{ 'data-testid': 'export-csv' }"
        @click="exportarCsv()" />
      <!-- Respaldar en vCard las cuentas con contactos guardados. A diferencia del
           CSV, no es «lo que se ve»: respalda la cuenta entera, así que sale
           mientras haya algo guardado, aunque esté todo en la papelera o filtrado. -->
      <ActionButton
        v-if="!sinPermiso && cuentasRespaldables.length > 0"
        variant="ghost"
        label=""
        icon="document-save-as"
        :loading="exporting"
        :icon-alt="t('exportar.vcf')"
        :title="t('exportar.vcf')"
        v-bind="{ 'data-testid': 'export-vcf' }"
        @click="exportarVcf()" />
      <!-- Importar contactos de un `.vcf`. Sólo si hay una libreta donde
           ponerlos —sin cuentas conectadas no hay dónde— y nunca con el almacén
           negado. -->
      <ActionButton
        v-if="!sinPermiso && addressBooks.length > 0"
        variant="ghost"
        label=""
        icon="document-import"
        :icon-alt="t('importar.vcf')"
        :title="t('importar.vcf')"
        v-bind="{ 'data-testid': 'import-vcf' }"
        @click="openImport()" />
      <!-- Importar contactos de un CSV (Google, Outlook, planillas): mapeando las
           columnas a los campos. Mismas condiciones que importar de vCard. -->
      <ActionButton
        v-if="!sinPermiso && addressBooks.length > 0"
        variant="ghost"
        label=""
        icon="x-office-spreadsheet"
        :icon-alt="t('csv.importar')"
        :title="t('csv.importar')"
        v-bind="{ 'data-testid': 'import-csv' }"
        @click="openCsvImport()" />
      <!-- Mi código QR: el de la tarjeta propia. Sólo si hay agenda que mirar. -->
      <ActionButton
        v-if="!sinPermiso && contactos.length > 0"
        variant="ghost"
        label=""
        icon="view-barcode-qr"
        :icon-alt="t('qr.mine')"
        :title="t('qr.mine')"
        v-bind="{ 'data-testid': 'my-qr' }"
        @click="showMyQr()" />
      <!-- Escanear un código QR de contacto con la cámara o desde una imagen
           (vasak-contacts#10). Sólo si hay una libreta donde poner lo leído. -->
      <ActionButton
        v-if="!sinPermiso && addressBooks.length > 0"
        variant="ghost"
        label=""
        icon="camera-web"
        :icon-alt="t('scan.show')"
        :title="t('scan.show')"
        v-bind="{ 'data-testid': 'scan-qr' }"
        @click="openScan()" />
      <!-- La papelera (vasak-contacts#9): sólo cuando hay algo adentro. Desde
           acá se restaura o se borra definitivo. -->
      <ActionButton
        v-if="!sinPermiso && trashedContacts.length > 0"
        variant="ghost"
        label=""
        icon="user-trash"
        :icon-alt="t('papelera.titulo')"
        :title="t('papelera.titulo')"
        v-bind="{ 'data-testid': 'open-trash' }"
        @click="openTrash()" />
      <!-- `ghost`, como los tres botones de la ventana que tiene al lado: los
           cuatro son controles de la barra y se leen como un grupo. -->
      <ActionButton
        variant="ghost"
        label=""
        icon="view-refresh"
        :icon-alt="t('lista.actualizar')"
        :title="t('lista.actualizar')"
        :disabled="cargando"
        @click="refresh()" />
    </template>

    <!-- El buscador siempre a la vista: es lo que se usa en una agenda, y
         esconderlo detrás de un atajo o un botón lo vuelve invisible para quien
         no lo conoce.

         **Centrado en el hueco que queda**, no en la ventana entera. Va en el
         contenido de la barra —la única ranura que crece— con `m-auto`, que en
         un contenedor flexible reparte lo que sobra a los dos lados. Estaba en
         `centro`, que centra respecto de la ventana: con el icono de un lado y
         el estado, el botón de actualizar y los tres controles del otro, el
         medio de la ventana no es el medio del hueco, y el campo quedaba
         corrido a la derecha con la mitad izquierda de la barra vacía.

         `m-auto` y no `mx-auto` porque la barra también puede ir a un costado:
         ahí el eje del hueco es el vertical, y el margen automático en los dos
         ejes centra en el que corresponda sin preguntar cuál es.

         Es el `BarSearch` de la librería, que resuelve el único caso donde
         «siempre a la vista» no se puede cumplir: con la barra a un costado hay
         cuarenta y ocho píxeles de ancho y un campo de texto ahí no se lee ni
         se escribe. Ahí queda la lupa y el campo se abre al lado de la barra. -->
    <template #barra>
      <div class="m-auto flex items-center gap-2">
        <BarSearch
          v-model="consulta"
          :collapsed="narrow"
          :placeholder="t('lista.buscar')"
          :label="t('lista.buscar')" />
        <!-- Cuántos hay, que con una búsqueda escrita es cuántos coinciden. Es
             la única respuesta que da el buscador cuando no encuentra nada.

             Al lado del campo y contando para el centrado: lo que se ve como
             una sola cosa es «campo más número», y centrar sólo el campo deja
             al conjunto corrido. Con el ancho mínimo, pasar de «9 contactos» a
             «124 contactos» no mueve el campo; sin él, cada dígito lo corría
             medio carácter, que es por lo que este número colgaba aparte. -->
        <span
          v-if="!narrow"
          class="min-w-24 whitespace-nowrap text-tx-muted text-xs tabular-nums"
          aria-live="polite">{{ countLabel }}</span>
      </div>
    </template>

    <!-- Sin permiso para leer el almacén, la agenda queda vacía y sin salida:
         en vez de las columnas vacías, un estado que lo dice y el botón que
         vuelve a abrir el diálogo. Ocupa la fila entera, así que con la ventana
         angosta se ve igual —una sola cosa centrada— sin nada que apilar. -->
    <div v-if="sinPermiso" class="flex min-h-0 min-w-0 flex-1 items-center justify-center">
      <EmptyState
        icon="dialog-password"
        :title="t('permiso.titulo')"
        :note="t('permiso.descripcion')">
        <div class="flex min-w-0 flex-col items-center gap-2">
          <ActionButton
            variant="primary"
            :label="t('permiso.pedir')"
            :loading="pidiendoPermiso"
            @click="reclamarPermiso" />
          <!-- El motivo de que no se pudiera ni pedir —el techo, un recurso
               ajeno—, debajo del botón y anunciado para el lector de pantalla. -->
          <p v-if="avisoPermiso" class="max-w-prose text-body-s text-tx-muted" role="status">
            {{ avisoPermiso }}
          </p>
        </div>
      </EmptyState>
    </div>
    <!-- Las secciones separadas por aire y no por líneas: cada una es una
         superficie redondeada, como los paneles del escritorio. -->
    <template v-else>
      <AccountsPanel
        :accounts="cuentas"
        :notices="avisos"
        :sync-statuses="syncStatuses"
        :refresh-failures="refreshFailures"
        :address-books="addressBooks"
        :hidden-books="hiddenBooks"
        :categories="categories"
        :selected-categories="selectedCategories"
        :duplicate-count="duplicateCount"
        :only-duplicates="onlyDuplicates"
        v-bind="{ 'data-pane': 'accounts' }"
        :class="paneClass('accounts', pane)"
        @forward="go('list')"
        @toggle-book="toggleBook"
        @toggle-category="toggleCategory"
        @clear-categories="clearCategories"
        @toggle-duplicates="toggleOnlyDuplicates" />
      <ContactList
        :contacts="visibles"
        :selected="elegido"
        :query="consulta"
        :loading="cargando"
        :count-label="narrow ? countLabel : ''"
        :wrap="narrow"
        :server-searching="buscandoEnServidor"
        v-bind="{ 'data-pane': 'list' }"
        :class="paneClass('list', pane)"
        @select="select"
        @search-server="buscarEnServidor"
        @back="go('accounts')" />
      <ContactDetail
        :contact="elegido"
        :is-own="own.isOwn(elegido)"
        :all-contacts="contactosActivos"
        :duplicate-group="elegido ? duplicateGroupOf(elegido) : []"
        :merge-members="elegido ? mergeMembersOf(elegido) : []"
        v-bind="{ 'data-pane': 'detail' }"
        :class="paneClass('detail', pane)"
        @back="go('list')"
        @edit="openEdit"
        @remove="removeContact"
        @resolve="openConflict"
        @qr="openQr"
        @open="select"
        @toggle-own="own.toggle"
        @merge="mergeGroup"
        @unmerge="unmerge" />
    </template>

    <!-- El aviso de que un borrado no se pudo: una barra al pie, que se cierra.
         No tapa la agenda, que sigue mostrando al contacto que volvió. -->
    <template #pie>
      <RevealTransition>
        <AlertMessage
          v-if="actionNotice"
          tone="error"
          variant="banner"
          icon="auto"
          dismissible
          :title="actionNotice"
          @close="actionNotice = ''" />
      </RevealTransition>
    </template>

    <!-- El formulario de crear o editar. Flota dentro de la ventana, así que es
         opaco (lo pone `DialogContent`); no cambia el formato de ninguna
         columna. -->
    <ContactForm
      v-model:open="formOpen"
      :contact="editing"
      :prefill="scanPrefill"
      :address-books="addressBooks"
      :saving="saving"
      :error="formError"
      @submit="submitForm" />

    <!-- El lector de código QR: cámara o imagen. Lo que lee abre el formulario
         de crear, precargado, para revisar antes de guardar. -->
    <ScanDialog v-model:open="scanOpen" @scanned="onScanned" />

    <!-- Importar un `.vcf`: elegir archivo y libreta, y revisar qué entra con
         los repetidos marcados. Flota dentro de la ventana, así que es opaco
         (lo pone `DialogContent`). -->
    <ImportDialog
      v-model:open="importOpen"
      :address-books="addressBooks"
      :existing="contactos"
      :importing="importando"
      :incoming-path="incomingPath"
      @submit="submitImport" />

    <!-- Importar un CSV: elegir archivo, mapear las columnas a los campos y
         revisar qué entra. Flota dentro de la ventana, así que es opaco. -->
    <CsvImportDialog
      v-model:open="csvOpen"
      :address-books="addressBooks"
      :importing="csvImportando"
      @submit="submitCsvImport" />

    <!-- La papelera: los contactos borrados en suave, para restaurarlos o
         borrarlos definitivo (vasak-contacts#9). Flota dentro de la ventana. -->
    <TrashDialog
      v-model:open="trashOpen"
      :trashed="trashedContacts"
      :busy="trashBusy"
      @restore="onRestore"
      @purge="onPurge"
      @empty="onEmptyTrash" />

    <!-- El código QR de una tarjeta, con las casillas de qué va. Flota dentro de
         la ventana, así que es opaco (lo pone `DialogContent`). -->
    <QrDialog v-model:open="qrOpen" :contact="qrContact" />

    <OwnCardDialog
      v-model:open="ownOpen"
      :loading="ownLooking"
      :proposal="ownProposal"
      @confirm="confirmOwnProposal" />

    <!-- La comparación de un conflicto: la versión local y la del servidor, con
         «mantener la mía» y «tomar la del servidor». Flota dentro de la ventana,
         así que es opaca (lo pone `DialogContent`). -->
    <ConflictDialog
      v-model:open="conflictOpen"
      :contact="conflictContact"
      :load="getConflict"
      :resolve="resolveConflict" />
  </WindowAppLayout>
</template>
