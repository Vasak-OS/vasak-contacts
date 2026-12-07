<script lang="ts" setup>
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import {
	ActionButton,
	Badge,
	EmptyState,
	ListRow,
	LoadingState,
	Panel,
	RevealTransition,
	SectionHeading,
} from '@vasakgroup/vue-libvasak';
import { computed } from 'vue';
import { type Contact, initialOf } from '@/tools/address-book';
import { interpolar } from '@/tools/interpolar';
import { NARROW_ONLY } from '@/tools/narrow-layout';
import { syncBadge } from '@/tools/sync-badge';

const props = defineProps<{
	contacts: Contact[];
	selected: Contact | null;
	query: string;
	loading: boolean;
	/**
	 * Cuántos hay, cuando no entra en la barra (ventana angosta): va al lado
	 * del botón de volver. Vacío, no se muestra.
	 */
	countLabel?: string;
	/** Con la ventana angosta, los nombres largos se parten en vez de cortarse. */
	wrap?: boolean;
	/** Mientras una búsqueda en el servidor está en vuelo: deshabilita el botón. */
	serverSearching?: boolean;
}>();
const emit = defineEmits<{
	select: [contact: Contact];
	/** Volver a las cuentas, con la ventana angosta. */
	back: [];
	/** Buscar en el servidor lo que la búsqueda local no encontró. */
	searchServer: [];
}>();

const { t } = useI18n();

/**
 * Los contactos agrupados por su inicial.
 *
 * Los grupos son lo que hace recorrible una lista de mil nombres: sin ellos hay
 * que leer renglón por renglón para saber por dónde va uno.
 *
 * Se arma sobre la lista **ya ordenada y ya filtrada**: agrupar antes de
 * filtrar dejaría letras con el encabezado puesto y nadie debajo.
 */
const groups = computed(() => {
	const out: { initial: string; contacts: Contact[] }[] = [];
	for (const contact of props.contacts) {
		const initial = initialOf(contact);
		const last = out.at(-1);
		if (last?.initial === initial) {
			last.contacts.push(contact);
		} else {
			out.push({ initial, contacts: [contact] });
		}
	}
	return out;
});

/** El `#` no es una letra: se dice con palabras. */
function titleOf(initial: string): string {
	return initial === '#' ? t('lista.otros') : initial;
}
</script>

<template>
  <Panel padding="none" scroll class="w-72 max-w-[35%] shrink-0">
    <!-- El ancho es el de siempre (`w-72`) mientras haya lugar, pero nunca más
         del 35 % de la fila, por lo mismo que el panel de cuentas: desde unos
         830 px de fila mide igual que antes, y por debajo le deja lugar a la
         ficha en vez de taparla. -->

    <!-- Con la ventana angosta, una columna por vez: de la lista se vuelve a
         las cuentas. Con la ventana ancha no existe. -->
    <div class="flex items-center justify-between gap-2 p-1" :class="NARROW_ONLY">
      <ActionButton
        variant="ghost"
        size="sm"
        icon="go-previous"
        icon-type="symbol"
        :label="t('nav.accounts')"
        v-bind="{ 'data-nav': '' }"
        @click="emit('back')" />
      <span
        v-if="countLabel"
        class="min-w-0 px-2 text-right text-tx-muted text-xs tabular-nums"
        aria-live="polite"
        data-testid="count">{{ countLabel }}</span>
    </div>
    <!-- Cargando, sin resultados, vacía o con contactos: una sola transición
         entre estados (spec §5.5), la de adentro del panel. Las filas no se
         animan una por una. Escribir en el buscador sólo anima al pasar de uno
         a otro estado —con resultados a sin ellos—; mientras sigue habiendo
         lista no se mueve nada. -->
    <RevealTransition mode="out-in">
    <LoadingState v-if="loading && contacts.length === 0" key="loading" size="sm" :label="t('lista.cargando')" />

    <!-- Una búsqueda sin resultados dice **qué** no se encontró. «No hay nada»
         a secas deja a la persona sin saber si escribió mal o si de verdad no
         tiene a nadie anotado. -->
    <EmptyState
      v-else-if="contacts.length === 0 && query.trim()"
      key="no-results"
      size="sm"
      icon=""
      :title="interpolar(t('lista.sinResultados'), query)">
      <!-- La salida cuando la agenda bajada no tiene a nadie: buscar en el
           servidor, para las libretas grandes que no se traen enteras
           (vasak-contacts#7, punto 3). Aparece sólo acá —sin resultados
           locales— porque buscar en la red con cada tecla le pega al servidor
           de más; acá ya se sabe que lo que hay en memoria no alcanzó. -->
      <ActionButton
        variant="primary"
        size="sm"
        :label="interpolar(t('lista.buscarServidor'), query)"
        :loading="serverSearching"
        v-bind="{ 'data-testid': 'search-server' }"
        @click="emit('searchServer')" />
    </EmptyState>
    <EmptyState v-else-if="contacts.length === 0" key="empty" size="sm" icon="" :title="t('lista.vacia')" />

    <div v-else key="list" class="min-w-0">
      <section v-for="group in groups" :key="group.initial">
        <!-- Pegado arriba al desplazar, con el fondo opaco del panel: la copia
             de acá llevaba `bg-ui-bg/95`, el fondo de la ventana encima del
             panel, y el contenido se transparentaba por debajo. -->
        <SectionHeading :title="titleOf(group.initial)" as="h3" sticky surface="panel" class="px-3" />
        <ul class="flex flex-col px-1">
          <li v-for="contact in group.contacts" :key="contact.url || contact.uid">
            <ListRow
              role="button"
              :truncate="!wrap"
              :title="contact.name || t('lista.sinNombre')"
              :description="contact.organization || undefined"
              :selected="contact.url === selected?.url"
              @click="emit('select', contact)">
              <!-- La insignia de la fila. «Del servidor» para lo que trajo la
                   búsqueda en el servidor (no está en la agenda bajada); si no,
                   «sin sincronizar» cuando el contacto tiene un cambio local sin
                   subir o un conflicto. Lo del servidor llega al día, así que
                   nunca choca con la de sincronización. Al día y local: ninguna. -->
              <template v-if="contact.from_server || syncBadge(contact.sync_state)" #trailing>
                <Badge
                  v-if="contact.from_server"
                  tone="info"
                  variant="soft"
                  size="sm"
                  :label="t('lista.delServidor')"
                  :title="t('lista.delServidor')" />
                <Badge
                  v-else-if="syncBadge(contact.sync_state)"
                  :tone="syncBadge(contact.sync_state)!.tone"
                  variant="soft"
                  size="sm"
                  dot
                  :label="t(syncBadge(contact.sync_state)!.key)"
                  :title="t(syncBadge(contact.sync_state)!.titleKey)" />
              </template>
            </ListRow>
          </li>
        </ul>
      </section>
    </div>
    </RevealTransition>
  </Panel>
</template>
