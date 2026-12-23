<script lang="ts" setup>
import { open as openWithSystem } from '@tauri-apps/plugin-shell';
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import {
	ActionButton,
	AlertMessage,
	Badge,
	Dialog,
	DialogBody,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	Disclosure,
	Panel,
	type PropertyItem,
	PropertyList,
	RevealTransition,
	SectionHeading,
} from '@vasakgroup/vue-libvasak';
import { computed, ref } from 'vue';
import ContactPhoto from '@/components/contacts/ContactPhoto.vue';
import { useMailHistory } from '@/composables/use-mail-history';
import { type Contact, canDelete, canEdit } from '@/tools/address-book';
import {
	addressLines,
	customFieldName,
	formatPartialDate,
	labelKey,
	languageName,
	relationKindKey,
	serviceName,
	webLink,
} from '@/tools/contact-fields';
import { enlaceDeCorreo, enlaceDeTelefono } from '@/tools/enlaces';
import { interpolar } from '@/tools/interpolar';
import { formatInteractionDate } from '@/tools/mail-history';
import { NARROW_FULL_LINE, NARROW_ONLY, NARROW_ROW_WRAP, NARROW_WRAP } from '@/tools/narrow-layout';
import { orgChartFor } from '@/tools/org-chart';
import { type ResolvedRelation, relationsFor } from '@/tools/relations';
import { reaskNoticeKey } from '@/tools/store-permission';
import { syncBadge } from '@/tools/sync-badge';

const props = defineProps<{
	contact: Contact | null;
	/** Si esta es la tarjeta de la persona («este soy yo»). */
	isOwn?: boolean;
	/** Todos los contactos cargados, para resolver las relaciones a sus fichas. */
	allContacts?: Contact[];
	/** El grupo de posibles repetidos que incluye a esta ficha (≥2 para proponer unir). */
	duplicateGroup?: Contact[];
	/** Si esta ficha es una fusión local: sus tarjetas de origen (≥2), para separar. */
	mergeMembers?: Contact[];
}>();
const emit = defineEmits<{
	/** Volver a la lista, con la ventana angosta. */
	back: [];
	/** Editar este contacto. Sólo se pide cuando se puede (`canEdit`). */
	edit: [contact: Contact];
	/** Borrar este contacto, ya confirmado. */
	remove: [contact: Contact];
	/** Resolver el conflicto de este contacto (abrir la comparación). */
	resolve: [contact: Contact];
	/** Mostrar el código QR de la tarjeta. */
	qr: [contact: Contact];
	/** Marcar o desmarcar esta tarjeta como la propia. */
	toggleOwn: [contact: Contact];
	/** Abrir la ficha de otro contacto (desde una relación resuelta). */
	open: [contact: Contact];
	/** Unir en una fusión local el grupo de posibles repetidos de esta ficha. */
	merge: [group: Contact[]];
	/** Deshacer la fusión local de esta ficha. */
	unmerge: [contact: Contact];
}>();

const { t, locale } = useI18n();

/** Si se puede editar o borrar el contacto que se está viendo. */
const editable = computed(() => (props.contact ? canEdit(props.contact) : false));

/** Si hay un grupo de posibles repetidos para proponer unir desde esta ficha. */
const canMerge = computed(() => (props.duplicateGroup?.length ?? 0) >= 2);
/** Si esta ficha es una fusión local que se puede separar. */
const isMergedCard = computed(() => (props.mergeMembers?.length ?? 0) >= 2);
/** Los nombres de las tarjetas unidas, para decir qué se juntó (y qué se descartó). */
const mergeMemberNames = computed(() =>
	(props.mergeMembers ?? []).map((m) => m.name || t('lista.sinNombre')).join(', ')
);
const removable = computed(() => (props.contact ? canDelete(props.contact) : false));

/** La insignia «sin sincronizar» del contacto, o `null` si está al día. */
const badge = computed(() => (props.contact ? syncBadge(props.contact.sync_state) : null));
/** Si el contacto chocó con el servidor y hay un conflicto que resolver. */
const inConflict = computed(() => props.contact?.sync_state === 'conflict');

/**
 * El historial de correo con esta persona. Apagado por omisión: no consulta
 * nada hasta que se enciende (`composables/use-mail-history.ts`).
 */
const mailHistory = useMailHistory(() => props.contact);
/** La sección sólo existe para un contacto con correo y de una cuenta. */
const showMailHistory = computed(
	() => !!props.contact?.account_id && (props.contact?.emails.length ?? 0) > 0
);

/** El diálogo de confirmar el borrado. */
const confirmingDelete = ref(false);

function askDelete() {
	confirmingDelete.value = true;
}

function confirmDelete() {
	if (props.contact) {
		emit('remove', props.contact);
	}
	confirmingDelete.value = false;
}

/** Lo último que se copió, para decirlo un momento. */
const copied = ref('');

async function copy(value: string) {
	try {
		await navigator.clipboard.writeText(value);
		copied.value = value;
		setTimeout(() => {
			if (copied.value === value) {
				copied.value = '';
			}
		}, 2000);
	} catch (e) {
		// Que no se pueda copiar no rompe nada: el valor está a la vista y se
		// puede seleccionar. Queda en la consola por si pasa siempre.
		console.error('no se pudo copiar', e);
	}
}

/**
 * Abre el correo, el teléfono o la web con la aplicación que corresponda.
 *
 * Por el `shell` del sistema (`xdg-open`) y no armando la ventana nosotros:
 * `mailto:` lo abre la aplicación de correo que la persona eligió, y una web
 * el navegador que eligió — que puede no ser el nuestro, y eso es lo correcto.
 *
 * Cómo se arma cada enlace está en `enlaces.ts` y en `contact-fields.ts`, con
 * sus trampas: la de correo hay que codificarla, la de teléfono limpiarla, y
 * una web sólo se abre si es `http` o `https`.
 */
async function openLink(link: string) {
	if (!link) {
		return;
	}
	try {
		await openWithSystem(link);
	} catch (e) {
		console.error('no se pudo abrir', e);
	}
}

/**
 * La etiqueta que puso quien hizo la tarjeta, traducida si es una de las de
 * siempre; o nada.
 */
function labelText(label: string): string {
	if (!label) {
		return '';
	}
	const key = labelKey(label);
	return key ? t(key) : label;
}

/** La etiqueta con el separador, para ir delante del valor. */
function labelPrefix(label: string): string {
	const text = labelText(label);
	return text ? `${text} · ` : '';
}

/** El tipo de una relación, traducido si se conoce; si no, como vino. */
function relationLabel(kind: string): string {
	if (!kind) {
		return '';
	}
	const key = relationKindKey(kind);
	return key ? t(key) : kind;
}

/**
 * La etiqueta delante del nombre. De frente, el tipo: «Jefe/a · Ana». Al revés,
 * vista desde la otra punta: «Jefe/a de Ana» —esta persona es el jefe de Ana.
 */
function relationPrefix(relation: ResolvedRelation): string {
	const label = relationLabel(relation.kind);
	if (!label) {
		return '';
	}
	return relation.direction === 'inverse'
		? `${interpolar(t('contact.relationInverse'), label)} `
		: `${label} · `;
}

/**
 * Las relaciones a mostrar: las del contacto y las que otros declaran hacia él,
 * con la otra ficha resuelta cuando se puede enlazar. Se dejan afuera las que no
 * tienen nada que mostrar —una referencia por uid a una tarjeta que no está
 * cargada.
 */
const relations = computed(() =>
	props.contact
		? relationsFor(props.contact, props.allContacts ?? []).filter((r) => r.name || r.contact)
		: []
);

/**
 * El organigrama de la organización de este contacto: el árbol
 * `manager`/`assistant` en preorden, para dibujarlo como lista con sangría. Va
 * vacío si el contacto no tiene vínculos de jefatura resolubles (ver
 * `orgChartFor`).
 */
const orgChart = computed(() =>
	props.contact ? orgChartFor(props.contact, props.allContacts ?? []) : []
);

/** Abrir la ficha de una relación resuelta (el `v-if` ya garantiza que no es null). */
function openRelated(contact: Contact | null): void {
	if (contact) {
		emit('open', contact);
	}
}

/** El cargo y la función juntos, sin repetir si dicen lo mismo. */
const position = computed(() => {
	const c = props.contact;
	if (!c) return '';
	const parts = [c.title, c.role].map((p) => p.trim()).filter((p) => p.length > 0);
	return [...new Set(parts)].join(' · ');
});

/** Las fechas que hay, con su nombre. */
const dates = computed(() => {
	const c = props.contact;
	if (!c) return [];
	const out: { key: string; label: string; text: string }[] = [];
	if (c.birthday) {
		out.push({
			key: 'birthday',
			label: t('contact.birthday'),
			text: formatPartialDate(c.birthday, locale.value),
		});
	}
	if (c.anniversary) {
		out.push({
			key: 'anniversary',
			label: t('contact.anniversary'),
			text: formatPartialDate(c.anniversary, locale.value),
		});
	}
	c.other_dates.forEach((d, i) => {
		const key = labelKey(d.label);
		out.push({
			key: `other-${i}`,
			label: key ? t(key) : d.label || t('contact.otherDate'),
			text: formatPartialDate(d.date, locale.value),
		});
	});
	return out.filter((d) => d.text);
});

/**
 * Lo de «Más datos», como pares de nombre y valor para la `PropertyList`: lo
 * que se consulta poco va plegado. El `id` es para el `key`: dos campos propios
 * pueden llamarse igual.
 */
const moreItems = computed<PropertyItem[]>(() => {
	const c = props.contact;
	if (!c) return [];
	const out: PropertyItem[] = [];
	if (c.languages.length > 0) {
		out.push({
			id: 'languages',
			label: t('contact.languages'),
			value: c.languages.map((tag) => languageName(tag, locale.value)).join(', '),
		});
	}
	if (c.time_zone) {
		out.push({ id: 'time-zone', label: t('contact.timeZone'), value: c.time_zone });
	}
	if (c.geo) {
		out.push({ id: 'geo', label: t('contact.location'), value: c.geo });
	}
	c.custom_fields.forEach((field, i) => {
		out.push({
			id: `custom-${i}-${field.name}`,
			label: customFieldName(field),
			value: field.value,
		});
	});
	return out;
});

/** Por qué no se ve la foto, cuando vale la pena decirlo. */
const photoNote = computed(() => {
	switch (props.contact?.photo_skipped) {
		case 'too_large':
			return t('contact.photoTooLarge');
		case 'insecure':
			return t('contact.photoInsecure');
		default:
			return '';
	}
});

/** Qué es la tarjeta, cuando no es una persona. */
const kindLabel = computed(() => {
	const kind = props.contact?.kind;
	return kind === 'org' || kind === 'group' || kind === 'location'
		? t(`contact.kinds.${kind}`)
		: '';
});
</script>

<template>
  <Panel as="section" padding="none" scroll class="@container flex-1">
    <!-- Contenedor de consultas: en una ventana angosta la ficha puede quedar
         en unos 130 px, y ahí la cabecera pone la foto arriba del nombre y cada
         fila pasa los botones abajo del valor, en vez de partir las palabras
         letra por letra. Desde 12rem de ficha —la ventana de 600 px ya los
         tiene— se ve igual que siempre. El comentario va adentro: arriba de la
         raíz la volvería un fragmento. -->

    <!-- Con la ventana angosta, una columna por vez: de la ficha se vuelve a la
         lista, que conserva el contacto elegido. Con la ventana ancha no
         existe, y la ficha mide lo mismo que siempre. -->
    <div class="flex border-ui-line-weak border-b p-1" :class="NARROW_ONLY">
      <ActionButton
        variant="ghost"
        size="sm"
        icon="go-previous"
        icon-type="symbol"
        :label="t('nav.contacts')"
        v-bind="{ 'data-nav': '' }"
        @click="emit('back')" />
    </div>

    <!-- Al elegir a otro, la ficha vieja se va y recién después entra la nueva
         (`out-in`, spec §5.5). Sin parpadeo: la clave es la del contacto, así
         que editar o refrescar al mismo no anima; y la ficha que sale es el
         DOM ya dibujado con sus datos —un vnode viejo no se vuelve a parchear
         mientras se va—, de modo que el cambio de `contact` no se ve en ella.
         El «elegí a alguien» entra y sale con la misma transición. -->
    <RevealTransition mode="out-in">
    <p v-if="!contact" key="empty" class="p-4 text-tx-muted text-sm">{{ t('contact.pickOne') }}</p>

    <div v-else :key="contact.url || contact.uid" class="flex min-w-0 flex-col">
      <header
        class="flex flex-col items-start gap-4 border-ui-line-weak border-b p-4 @min-[12rem]:flex-row @min-[12rem]:items-center">
        <ContactPhoto :contact="contact" />
        <div class="flex min-w-0 flex-col gap-1">
          <h1 class="break-words font-title text-xl">{{ contact.name || t('lista.sinNombre') }}</h1>
          <p v-if="contact.nickname" class="text-tx-muted text-sm" data-testid="nickname">
            «{{ contact.nickname }}»
          </p>
          <p v-if="position || contact.organization" class="text-sm" data-testid="position">
            <span v-if="position">{{ position }}</span>
            <span v-if="position && contact.organization" class="text-tx-muted"> — </span>
            <span v-if="contact.organization" class="text-tx-muted">{{ contact.organization }}</span>
          </p>
          <p v-if="kindLabel" class="text-tx-muted text-xs">{{ kindLabel }}</p>
          <div v-if="isOwn" class="flex">
            <Badge tone="accent" variant="soft" size="sm" :label="t('qr.isMe')" v-bind="{ 'data-testid': 'own-badge' }" />
          </div>
          <!-- La insignia «sin sincronizar», si el contacto tiene un cambio sin
               subir o un conflicto. El mismo tono y texto que en la lista
               (`tools/sync-badge.ts`). -->
          <div v-if="badge" class="flex">
            <Badge
              :tone="badge.tone"
              variant="soft"
              size="sm"
              dot
              :label="t(badge.key)"
              :title="t(badge.titleKey)"
              v-bind="{ 'data-testid': 'sync-badge' }" />
          </div>
          <ul v-if="contact.categories.length > 0" class="flex flex-wrap gap-1" :aria-label="t('contact.categories')">
            <!-- Una insignia de contorno: es una etiqueta de quien hizo la tarjeta,
                 no un estado, y no tiene que competir con el nombre. -->
            <li v-for="category in contact.categories" :key="category" class="flex min-w-0">
              <Badge variant="outline" :label="category" />
            </li>
          </ul>
        </div>

        <!-- Editar y borrar, arriba a la derecha. `ml-auto` los empuja al borde;
             con la ficha angosta la cabecera ya apila la foto y el nombre, y los
             botones caen a su propio renglón sin pisarse.

             Editar se deshabilita hasta que el contacto tenga ETag (punto 5): un
             contacto recién creado, o cualquiera mientras el almacén no entregue
             el ETag, se muestra «pendiente» y no se puede editar sin arriesgar a
             pisar un cambio de otro lado. -->
        <div class="flex shrink-0 flex-wrap gap-1 @min-[12rem]:ml-auto @min-[12rem]:self-start">
          <!-- «Este soy yo» alterna: es la marca de la tarjeta propia, la que
               usa «mi QR». Apretado = es la mía. -->
          <ActionButton
            variant="ghost"
            size="sm"
            icon="avatar-default"
            icon-type="symbol"
            :label="t('qr.thisIsMe')"
            :pressed="isOwn === true"
            :title="isOwn ? t('qr.unmarkMe') : t('qr.markMe')"
            v-bind="{ 'data-testid': 'toggle-own' }"
            @click="emit('toggleOwn', contact)" />
          <ActionButton
            variant="ghost"
            size="sm"
            icon="view-barcode-qr"
            icon-type="symbol"
            :label="t('qr.show')"
            :title="t('qr.show')"
            v-bind="{ 'data-testid': 'show-qr' }"
            @click="emit('qr', contact)" />
          <ActionButton
            variant="ghost"
            size="sm"
            icon="document-edit"
            icon-type="symbol"
            :label="t('form.edit')"
            :title="editable ? t('form.edit') : t('form.editPending')"
            :disabled="!editable"
            @click="emit('edit', contact)" />
          <ActionButton
            v-if="removable"
            variant="ghost"
            size="sm"
            icon="user-trash"
            icon-type="symbol"
            :label="t('form.delete')"
            :title="t('form.delete')"
            @click="askDelete" />
        </div>
      </header>

      <div class="flex flex-col gap-4 p-4">
        <!-- El conflicto se avisa arriba, con el botón que abre la comparación:
             un cambio local chocó con el servidor y la persona tiene que elegir
             cuál queda. No tapa la ficha, que sigue mostrando la versión local. -->
        <AlertMessage
          v-if="inConflict"
          tone="warning"
          variant="banner"
          icon="auto"
          :title="t('conflict.bannerTitle')"
          v-bind="{ 'data-testid': 'conflict-banner' }">
          {{ t('conflict.bannerBody') }}
          <template #actions>
            <ActionButton
              variant="primary"
              size="sm"
              :label="t('conflict.resolve')"
              @click="emit('resolve', contact)" />
          </template>
        </AlertMessage>

        <!-- Posible repetido: se propone unir, nunca se une solo. La fusión es
             local y reversible (vasak-contacts#5). -->
        <AlertMessage
          v-if="canMerge"
          tone="info"
          variant="banner"
          icon="auto"
          :title="t('duplicados.unirTitulo')"
          v-bind="{ 'data-testid': 'merge-banner' }">
          {{ interpolar(t('duplicados.unirCuerpo'), duplicateGroup?.length ?? 2) }}
          <template #actions>
            <ActionButton
              variant="primary"
              size="sm"
              :label="t('duplicados.unir')"
              @click="emit('merge', duplicateGroup ?? [])" />
          </template>
        </AlertMessage>

        <!-- Ficha unida: se puede separar siempre. Se listan las tarjetas de
             origen, así se ve qué se juntó y qué valor único se descartó. -->
        <AlertMessage
          v-else-if="isMergedCard"
          tone="info"
          variant="banner"
          icon="auto"
          :title="t('duplicados.unidaTitulo')"
          v-bind="{ 'data-testid': 'merged-banner' }">
          {{ interpolar(t('duplicados.unidaCuerpo'), mergeMemberNames) }}
          <template #actions>
            <ActionButton
              variant="secondary"
              size="sm"
              :label="t('duplicados.separar')"
              @click="emit('unmerge', contact)" />
          </template>
        </AlertMessage>

        <p v-if="photoNote" class="text-tx-muted text-xs" data-testid="photo-note">{{ photoNote }}</p>

        <!-- La clave lleva la posición y la etiqueta, no sólo el valor: un
             contacto puede tener el mismo número anotado como «casa» y como
             «celular», y con claves repetidas Vue reusa la fila equivocada al
             actualizar. -->
        <section v-if="contact.emails.length > 0" class="flex flex-col gap-1">
          <SectionHeading as="h2" :title="t('contact.emails')" />
          <div
            v-for="(email, i) in contact.emails"
            :key="`${i}-${email.label}-${email.value}`"
            class="flex items-center gap-2 @max-[12rem]:flex-wrap"
            :class="NARROW_ROW_WRAP">
            <span class="min-w-0 flex-1 truncate text-sm @max-[12rem]:basis-full" :class="[NARROW_WRAP, NARROW_FULL_LINE]">
              <span class="text-tx-muted text-xs">{{ labelPrefix(email.label) }}</span>{{ email.value }}
            </span>
            <ActionButton
              class="shrink-0"
              variant="ghost"
              size="sm"
              :label="t('contact.write')"
              @click="openLink(enlaceDeCorreo(email.value))" />
            <ActionButton
              class="shrink-0"
              variant="ghost"
              size="sm"
              :label="copied === email.value ? t('contact.copied') : t('contact.copy')"
              @click="copy(email.value)" />
          </div>
        </section>

        <!-- El historial de correo: fecha, asunto y de quién, sin el cuerpo. Se
             consulta al abrir la ficha y no se guarda. Apagado por omisión, así
             que lo primero que se ve es qué es y el botón para encenderlo. -->
        <section v-if="showMailHistory" class="flex min-w-0 flex-col gap-1" data-testid="mail-history">
          <div class="flex min-w-0 flex-wrap items-center justify-between gap-1">
            <SectionHeading as="h2" :title="t('mailHistory.title')" />
            <ActionButton
              class="shrink-0"
              variant="ghost"
              size="sm"
              :label="mailHistory.enabled.value ? t('mailHistory.disable') : t('mailHistory.enable')"
              v-bind="{ 'data-testid': 'mail-history-toggle' }"
              @click="mailHistory.setEnabled(!mailHistory.enabled.value)" />
          </div>

          <p v-if="mailHistory.state.value === 'off'" class="text-tx-muted text-sm" data-testid="mail-history-off">
            {{ t('mailHistory.off') }}
          </p>
          <p v-else-if="mailHistory.state.value === 'loading'" class="text-tx-muted text-sm" role="status">
            {{ t('mailHistory.loading') }}
          </p>
          <div v-else-if="mailHistory.state.value === 'denied'" class="flex min-w-0 flex-col items-start gap-2" data-testid="mail-history-denied">
            <p class="text-tx-muted text-sm" role="status">{{ t('mailHistory.denied') }}</p>
            <ActionButton
              variant="secondary"
              size="sm"
              :label="t('permiso.pedir')"
              :loading="mailHistory.asking.value"
              @click="mailHistory.askAgain()" />
            <p v-if="mailHistory.reaskError.value" class="text-tx-muted text-xs" role="status">
              {{ t(reaskNoticeKey(mailHistory.reaskError.value)) }}
            </p>
          </div>
          <p v-else-if="mailHistory.state.value === 'unavailable'" class="text-tx-muted text-sm" data-testid="mail-history-unavailable">
            {{ t('mailHistory.unavailable') }}
          </p>
          <p
            v-else-if="mailHistory.state.value === 'ready' && mailHistory.items.value.length === 0"
            class="text-tx-muted text-sm"
            data-testid="mail-history-empty">
            {{ t('mailHistory.empty') }}
          </p>
          <ul v-else-if="mailHistory.state.value === 'ready'" class="flex min-w-0 flex-col gap-2" data-testid="mail-history-list">
            <!-- Un renglón con el asunto y debajo la fecha y de quién: apilado
                 sirve igual a 240 px que a 1200, sin cortar nada importante. -->
            <li
              v-for="item in mailHistory.items.value"
              :key="`${item.uid}-${item.date_ts}`"
              class="flex min-w-0 flex-col">
              <span class="truncate text-sm">{{ item.subject || t('mailHistory.noSubject') }}</span>
              <span class="truncate text-tx-muted text-xs">
                {{ [formatInteractionDate(item.date_ts, locale), interpolar(t('mailHistory.from'), item.from_addr)].filter(Boolean).join(' · ') }}
              </span>
            </li>
          </ul>
        </section>

        <section v-if="contact.phones.length > 0" class="flex flex-col gap-1">
          <SectionHeading as="h2" :title="t('contact.phones')" />
          <div
            v-for="(phone, i) in contact.phones"
            :key="`${i}-${phone.label}-${phone.value}`"
            class="flex items-center gap-2 @max-[12rem]:flex-wrap"
            :class="NARROW_ROW_WRAP">
            <span class="min-w-0 flex-1 truncate text-sm @max-[12rem]:basis-full" :class="[NARROW_WRAP, NARROW_FULL_LINE]">
              <span class="text-tx-muted text-xs">{{ labelPrefix(phone.label) }}</span>{{ phone.value }}
            </span>
            <!-- Sin botón si el «número» no tiene dígitos: uno que no hace
                 nada al apretarlo es peor que no estar. -->
            <ActionButton
              class="shrink-0"
              v-if="enlaceDeTelefono(phone.value)"
              variant="ghost"
              size="sm"
              :label="t('contact.call')"
              @click="openLink(enlaceDeTelefono(phone.value))" />
            <ActionButton
              class="shrink-0"
              variant="ghost"
              size="sm"
              :label="copied === phone.value ? t('contact.copied') : t('contact.copy')"
              @click="copy(phone.value)" />
          </div>
        </section>

        <!-- La dirección en renglones, en un `address` y no en un párrafo: es
             lo que es, y un lector de pantalla lo dice. -->
        <section v-if="contact.addresses.length > 0" class="flex flex-col gap-2" data-testid="addresses">
          <SectionHeading as="h2" :title="t('contact.addresses')" />
          <div
            v-for="(address, i) in contact.addresses"
            :key="`${i}-${address.label}-${address.street}`"
            class="flex items-start gap-2 @max-[12rem]:flex-wrap"
            :class="NARROW_ROW_WRAP">
            <div class="min-w-0 flex-1 text-sm @max-[12rem]:basis-full" :class="NARROW_FULL_LINE">
              <span v-if="address.label" class="text-tx-muted text-xs">{{ labelText(address.label) }}</span>
              <address class="not-italic">
                <span v-for="(line, j) in addressLines(address)" :key="j" class="block">{{ line }}</span>
              </address>
            </div>
            <ActionButton
              class="shrink-0"
              variant="ghost"
              size="sm"
              :label="copied === addressLines(address).join('\n') ? t('contact.copied') : t('contact.copy')"
              @click="copy(addressLines(address).join('\n'))" />
          </div>
        </section>

        <section v-if="dates.length > 0" class="flex flex-col gap-1" data-testid="dates">
          <SectionHeading as="h2" :title="t('contact.dates')" />
          <p v-for="date in dates" :key="date.key" class="text-sm">
            <span class="text-tx-muted text-xs">{{ date.label }} · </span>{{ date.text }}
          </p>
        </section>

        <section v-if="contact.websites.length > 0" class="flex flex-col gap-1" data-testid="websites">
          <SectionHeading as="h2" :title="t('contact.websites')" />
          <div
            v-for="(site, i) in contact.websites"
            :key="`${i}-${site.value}`"
            class="flex items-center gap-2 @max-[12rem]:flex-wrap"
            :class="NARROW_ROW_WRAP">
            <span class="min-w-0 flex-1 truncate text-sm @max-[12rem]:basis-full" :class="[NARROW_WRAP, NARROW_FULL_LINE]">
              <span class="text-tx-muted text-xs">{{ labelPrefix(site.label) }}</span>{{ site.value }}
            </span>
            <!-- Sólo si es una web de verdad: una `javascript:` no se abre. -->
            <ActionButton
              class="shrink-0"
              v-if="webLink(site.value)"
              variant="ghost"
              size="sm"
              :label="t('contact.open')"
              @click="openLink(webLink(site.value))" />
            <ActionButton
              class="shrink-0"
              variant="ghost"
              size="sm"
              :label="copied === site.value ? t('contact.copied') : t('contact.copy')"
              @click="copy(site.value)" />
          </div>
        </section>

        <section v-if="contact.social.length > 0" class="flex flex-col gap-1" data-testid="social">
          <SectionHeading as="h2" :title="t('contact.social')" />
          <div
            v-for="(profile, i) in contact.social"
            :key="`${i}-${profile.service}-${profile.handle}`"
            class="flex items-center gap-2 @max-[12rem]:flex-wrap"
            :class="NARROW_ROW_WRAP">
            <span class="min-w-0 flex-1 truncate text-sm @max-[12rem]:basis-full" :class="[NARROW_WRAP, NARROW_FULL_LINE]">
              <span class="text-tx-muted text-xs">{{
                serviceName(profile.service) ? `${serviceName(profile.service)} · ` : labelPrefix(profile.label)
              }}</span>{{ profile.handle }}
            </span>
            <ActionButton
              class="shrink-0"
              v-if="webLink(profile.url)"
              variant="ghost"
              size="sm"
              :label="t('contact.open')"
              @click="openLink(webLink(profile.url))" />
            <ActionButton
              class="shrink-0"
              variant="ghost"
              size="sm"
              :label="copied === profile.handle ? t('contact.copied') : t('contact.copy')"
              @click="copy(profile.handle)" />
          </div>
        </section>

        <section v-if="relations.length > 0" class="flex flex-col gap-1" data-testid="relations">
          <SectionHeading as="h2" :title="t('contact.relations')" />
          <div
            v-for="(relation, i) in relations"
            :key="`${i}-${relation.kind}-${relation.name}`"
            class="flex items-center gap-2 @max-[12rem]:flex-wrap"
            :class="NARROW_ROW_WRAP">
            <span class="min-w-0 flex-1 truncate text-sm @max-[12rem]:basis-full" :class="[NARROW_WRAP, NARROW_FULL_LINE]">
              <span class="text-tx-muted text-xs">{{ relationPrefix(relation) }}</span>{{ relation.name }}
            </span>
            <ActionButton
              class="shrink-0"
              v-if="relation.contact"
              variant="ghost"
              size="sm"
              :label="t('contact.open')"
              @click="openRelated(relation.contact)" />
          </div>
        </section>

        <!-- El organigrama: el árbol jefe/asistente de la organización, como lista
             con sangría. La sangría es sólo visual; la jerarquía la lleva el
             `role="tree"` con el `aria-level` de cada renglón, para que un lector
             de pantalla sepa quién depende de quién y no reciba una lista plana.
             El contacto que se está viendo va resaltado. -->
        <section v-if="orgChart.length > 0" class="flex flex-col gap-1" data-testid="org-chart">
          <SectionHeading as="h2" :title="t('contact.orgChart')" />
          <div role="tree" :aria-label="t('contact.orgChart')" class="flex flex-col gap-1">
            <div
              v-for="node in orgChart"
              :key="`org-${node.contact.uid}`"
              role="treeitem"
              :aria-level="node.depth + 1"
              :aria-selected="node.current"
              class="flex items-center gap-2 @max-[12rem]:flex-wrap"
              :class="NARROW_ROW_WRAP"
              :style="{ paddingInlineStart: `${node.depth * 1.25}rem` }">
              <span
                class="min-w-0 flex-1 truncate text-sm @max-[12rem]:basis-full"
                :class="[NARROW_WRAP, NARROW_FULL_LINE, node.current ? 'font-semibold' : '']">
                {{ node.contact.name || t('lista.sinNombre') }}
                <span v-if="node.relation === 'assistant'" class="text-tx-muted text-xs">· {{ t('form.relations.assistant') }}</span>
              </span>
              <ActionButton
                class="shrink-0"
                v-if="!node.current"
                variant="ghost"
                size="sm"
                :label="t('contact.open')"
                v-bind="{ 'aria-label': interpolar(t('contact.openNamed'), node.contact.name || t('lista.sinNombre')) }"
                @click="openRelated(node.contact)" />
            </div>
          </div>
        </section>

        <section v-if="contact.notes.trim()" class="flex flex-col gap-1">
          <SectionHeading as="h2" :title="t('contact.notes')" />
          <!-- `pre-wrap` y no HTML: la nota la escribió quien hizo la tarjeta,
               que puede ser cualquiera. Se muestra, no se interpreta. -->
          <pre class="whitespace-pre-wrap break-words font-sans text-sm">{{ contact.notes }}</pre>
        </section>

        <!-- Lo que se consulta poco, plegado: sin esto la ficha de alguien con
             cada campo cargado es un formulario de treinta renglones.

             Sin que la ficha cambie de largo (`tests/detail-layout.test.ts`):
             - cerrado, la cabecera del `Disclosure` es un botón de 32 px —el
               mínimo para tocarlo— y el `summary` de antes medía 20. Los
               márgenes negativos le devuelven esos 12 px (6 arriba, 6 abajo)
               y corren la flecha al borde, donde estaba el triángulo;
             - abierto, la región lleva 4 px más de relleno que el `mt-2` de
               antes y la `PropertyList` 4 px más entre filas que el `dl`: el
               margen de abajo crece a 14 px sólo entonces (`data-open`). -->
        <Disclosure
          v-if="moreItems.length > 0"
          :title="t('contact.more')"
          class="-mx-2 -my-1.5 data-[open=true]:-mb-3.5"
          v-bind="{ 'data-testid': 'more' }">
          <!-- Las coordenadas con cifras de ancho fijo, como antes, para que
               se lean en columna. -->
          <!-- Con la ventana ancha, nombre y valor en dos columnas como el `dl`
               de antes, aunque la ficha mida menos de 20rem (a 600 mide unos
               230 px y la lista ponía el nombre arriba del valor: 12 px más de
               ficha). Con la ventana angosta la ficha ocupa la fila entera y
               la lista se acomoda sola. -->
          <PropertyList
            :items="moreItems"
            class="@min-[36rem]/row:[&_dl]:grid-cols-[minmax(0,max-content)_minmax(0,1fr)] @min-[36rem]/row:[&_dl>div]:col-span-2">
            <template #value="{ item }">
              <span :class="item.id === 'geo' ? 'tabular-nums' : ''">{{ item.value }}</span>
            </template>
          </PropertyList>
        </Disclosure>

      </div>
    </div>
    </RevealTransition>

    <!-- Confirmar el paso a la papelera: es un borrado **suave** y reversible
         (vasak-contacts#9) —se restaura desde la papelera y no toca el servidor
         hasta purgarlo—, así que no asusta, sólo confirma. El diálogo flota
         dentro de la ventana, así que es opaco (lo pone `DialogContent`). -->
    <Dialog v-model:open="confirmingDelete">
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{{ t('form.deleteTitle') }}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <p class="text-body-m">
            {{ interpolar(t('form.deleteConfirm'), contact?.name || t('lista.sinNombre')) }}
          </p>
        </DialogBody>
        <DialogFooter>
          <ActionButton
            variant="secondary"
            :label="t('form.cancel')"
            @click="confirmingDelete = false" />
          <ActionButton variant="primary" :label="t('form.moveToTrash')" @click="confirmDelete" />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </Panel>
</template>
