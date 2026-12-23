<script lang="ts" setup>
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import {
	ActionButton,
	Dialog,
	DialogBody,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	EmptyState,
	ListRow,
} from '@vasakgroup/vue-libvasak';
import { computed, ref, watch } from 'vue';
import type { Contact } from '@/tools/address-book';
import { claveSegunCantidad, interpolar } from '@/tools/interpolar';
import { daysAgo, TRASH_TTL_DAYS, type TrashedContact, trashKey } from '@/tools/trash';

const props = defineProps<{
	open: boolean;
	/** Los contactos en la papelera, con cuándo se borraron. Ver `trashedView`. */
	trashed: TrashedContact[];
	/**
	 * Mientras una purga o un vaciado está en curso. Desactiva restaurar, purgar y
	 * vaciar: sin esto, con un borrado real en vuelo se podría «restaurar» un
	 * contacto cuyo `delete_contact` ya salió —la fila desaparecería de la papelera
	 * pero el almacén lo borraría igual— y perderlo. Con las acciones quietas hasta
	 * que la operación termina, no hay esa carrera.
	 */
	busy?: boolean;
}>();

const emit = defineEmits<{
	'update:open': [open: boolean];
	/** Restaurar: devolver un contacto a la agenda. */
	restore: [key: string];
	/** Purgar: borrarlo de verdad (del almacén y del servidor). */
	purge: [contact: Contact];
	/** Vaciar: purgar todo lo que hay en la papelera. */
	empty: [];
}>();

const { t } = useI18n();

const vacia = computed(() => props.trashed.length === 0);

/** El plazo tras el cual un contacto se purga solo, para explicarlo. */
const retencion = computed(() =>
	interpolar(t(claveSegunCantidad('papelera.retencion', TRASH_TTL_DAYS)), TRASH_TTL_DAYS)
);

/** «Borrado hoy» / «borrado hace N días», para la fila de cada contacto. */
function cuando(deletedAt: number): string {
	const dias = daysAgo(deletedAt, Date.now());
	if (dias === 0) return t('papelera.borradoHoy');
	return interpolar(t(claveSegunCantidad('papelera.borradoHace', dias)), dias);
}

/** Un renglón corto bajo el nombre: el primer correo o teléfono. */
function detalle(contact: Contact): string {
	return contact.emails[0]?.value || contact.phones[0]?.value || '';
}

/**
 * La confirmación de un borrado definitivo. `pendiente` es el contacto a purgar,
 * o `'all'` para vaciar toda la papelera; `null` cuando no hay nada que
 * confirmar. Purgar es irreversible y además borra en el servidor, así que se
 * confirma siempre (a diferencia de mandar a la papelera, que se puede deshacer).
 */
const pendiente = ref<Contact | 'all' | null>(null);

function pedirPurgar(contact: Contact) {
	pendiente.value = contact;
}

function pedirVaciar() {
	pendiente.value = 'all';
}

const confirmTexto = computed(() => {
	if (pendiente.value === null) return '';
	if (pendiente.value === 'all') {
		return interpolar(
			t(claveSegunCantidad('papelera.vaciarConfirma', props.trashed.length)),
			props.trashed.length
		);
	}
	return interpolar(t('papelera.purgarConfirma'), pendiente.value.name || t('lista.sinNombre'));
});

function confirmar() {
	if (pendiente.value === 'all') {
		emit('empty');
	} else if (pendiente.value) {
		// Se reresuelve el contacto vigente por su identidad antes de emitir: si el
		// almacén sincronizó mientras el diálogo estaba abierto, el `etag` del
		// snapshot quedó viejo y purgar con él fallaría la precondición. Si ya no
		// está en la papelera —se restauró o se purgó por otro lado—, no se emite.
		const key = trashKey(pendiente.value);
		const actual = props.trashed.find((item) => trashKey(item.contact) === key)?.contact;
		if (actual) {
			emit('purge', actual);
		}
	}
	pendiente.value = null;
}

// Cada apertura cierra cualquier confirmación que hubiera quedado.
watch(
	() => props.open,
	(abierto) => {
		if (abierto) pendiente.value = null;
	}
);
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent size="wide">
      <DialogHeader closable :close-label="t('form.cancel')">
        <DialogTitle>{{ t('papelera.titulo') }}</DialogTitle>
      </DialogHeader>

      <DialogBody>
        <!-- Vacía: un estado que lo dice, no columnas en blanco. -->
        <EmptyState
          v-if="vacia"
          icon="user-trash"
          :title="t('papelera.vaciaTitulo')"
          :note="t('papelera.vaciaNota')" />

        <div v-else class="flex flex-col gap-3">
          <p class="text-body-s text-tx-muted">{{ retencion }}</p>
          <div class="max-h-80 overflow-y-auto">
            <ul class="flex flex-col gap-1">
              <li v-for="item in trashed" :key="item.contact.url">
                <ListRow
                  :title="item.contact.name || t('lista.sinNombre')"
                  :description="detalle(item.contact) || cuando(item.deletedAt)"
                  truncate>
                  <template #trailing>
                    <div class="flex items-center gap-1">
                      <!-- Restaurar: devuelve el contacto intacto. Es la salida
                           esperada de la papelera, así que va primero. -->
                      <ActionButton
                        variant="ghost"
                        icon="edit-undo"
                        icon-type="symbol"
                        label=""
                        :disabled="busy"
                        :icon-alt="t('papelera.restaurar')"
                        :title="t('papelera.restaurar')"
                        v-bind="{ 'data-testid': 'trash-restore' }"
                        @click="emit('restore', item.contact.url)" />
                      <!-- Borrar definitivo: pide confirmación (es irreversible y
                           además borra en el servidor). -->
                      <ActionButton
                        variant="ghost"
                        icon="user-trash"
                        icon-type="symbol"
                        label=""
                        :disabled="busy"
                        :icon-alt="t('papelera.purgar')"
                        :title="t('papelera.purgar')"
                        v-bind="{ 'data-testid': 'trash-purge' }"
                        @click="pedirPurgar(item.contact)" />
                    </div>
                  </template>
                </ListRow>
              </li>
            </ul>
          </div>
        </div>
      </DialogBody>

      <DialogFooter>
        <ActionButton
          variant="secondary"
          :label="t('form.cancel')"
          @click="emit('update:open', false)" />
        <ActionButton
          v-if="!vacia"
          variant="danger"
          icon="user-trash"
          icon-type="symbol"
          :disabled="busy"
          :label="t('papelera.vaciar')"
          v-bind="{ 'data-testid': 'trash-empty' }"
          @click="pedirVaciar()" />
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <!-- Confirmar un borrado definitivo (uno o toda la papelera): irreversible y
       borra en el servidor, así que se pregunta antes. -->
  <Dialog :open="pendiente !== null" @update:open="(v: boolean) => { if (!v) pendiente = null; }">
    <DialogContent>
      <DialogHeader closable :close-label="t('form.cancel')">
        <DialogTitle>{{ t('papelera.purgarTitulo') }}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <p class="text-body-s text-tx-main">{{ confirmTexto }}</p>
      </DialogBody>
      <DialogFooter>
        <ActionButton variant="secondary" :label="t('form.cancel')" @click="pendiente = null" />
        <ActionButton
          variant="danger"
          :label="t('papelera.purgar')"
          v-bind="{ 'data-testid': 'trash-purge-confirm' }"
          @click="confirmar()" />
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
