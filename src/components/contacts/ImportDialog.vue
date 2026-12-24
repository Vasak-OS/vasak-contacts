<script lang="ts" setup>
import { invoke } from '@tauri-apps/api/core';
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import {
	ActionButton,
	Badge,
	Checkbox,
	Dialog,
	DialogBody,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	ListRow,
	SelectField,
	type SelectOption,
} from '@vasakgroup/vue-libvasak';
import { computed, ref, watch } from 'vue';
import type { Contact } from '@/tools/address-book';
import { importReadErrorText, pickImportFile } from '@/tools/import-dialog';
import { existingCount, type ImportEntry, markExisting } from '@/tools/import-vcf';
import { interpolar } from '@/tools/interpolar';
import type { AddressBook } from '@/tools/library-filter';

const props = defineProps<{
	open: boolean;
	/** Las libretas donde se puede importar, para elegir el destino. */
	addressBooks: AddressBook[];
	/** La agenda actual, para marcar qué tarjetas del archivo ya están (por `UID`). */
	existing: Contact[];
	/** Mientras el padre escribe: desactiva el botón y gira el primario. */
	importing?: boolean;
	/** Un `.vcf` que llegó por argumento o «abrir con»: salta directo a la vista previa. */
	incomingPath?: string | null;
}>();

const emit = defineEmits<{
	'update:open': [open: boolean];
	/** Importar lo elegido: el padre arma los parches y escribe por `save_contact`. */
	submit: [value: { accountId: string; addressBookId: string; contacts: Contact[] }];
}>();

const { t } = useI18n();

/** `pick`: elegir el archivo. `preview`: revisar qué entra y a qué libreta. */
const step = ref<'pick' | 'preview'>('pick');
/** Las tarjetas leídas del archivo, marcadas según si ya están en la agenda. */
const entries = ref<ImportEntry[]>([]);
/** Qué tarjetas entran, una por entrada: las nuevas sí, las repetidas no. */
const picked = ref<boolean[]>([]);
/** La libreta elegida, como `AddressBook.key`. */
const targetKey = ref('');
/** El motivo cuando no se pudo leer el archivo, ya traducido. */
const readError = ref('');
/** Mientras se lee el archivo elegido: el diálogo del sistema ya cerró. */
const reading = ref(false);

/** Las libretas para el desplegable, con el nombre de su cuenta. */
const bookOptions = computed<SelectOption<string>[]>(() =>
	props.addressBooks.map((book) => ({ value: book.key, label: book.name }))
);
/** La libreta elegida, o `null` si todavía ninguna. */
const targetBook = computed(
	() => props.addressBooks.find((book) => book.key === targetKey.value) ?? null
);

/** Cuántas tarjetas del archivo ya están en la agenda. */
const yaExisten = computed(() => existingCount(entries.value));
/** Las tarjetas elegidas para importar. */
const elegidas = computed(() =>
	entries.value.filter((_, index) => picked.value[index]).map((entry) => entry.contact)
);
/** Se puede importar con una libreta y al menos una tarjeta elegida. */
const puedeImportar = computed(
	() => !props.importing && targetBook.value !== null && elegidas.value.length > 0
);

/** Todas elegidas / algunas elegidas, para la casilla de «elegir todas». */
const todasElegidas = computed(
	() => entries.value.length > 0 && picked.value.every((value) => value)
);
const algunasElegidas = computed(() => picked.value.some((value) => value));

/** La última ruta entrante leída, para no releer la misma dos veces. */
const lastReadPath = ref<string | null>(null);
/**
 * Un contador que crece con cada lectura, para descartar el resultado de una que
 * quedó vieja. `import_vcf` es asíncrono: entre que se pide y que contesta, el
 * diálogo pudo cerrarse o pudo arrancar otra lectura (la cola del padre abre la
 * siguiente ruta al cerrarse ésta). Sin esto, la respuesta tardía de la lectura
 * vieja pisaría la vista previa —o el reinicio— de la nueva.
 */
const readSeq = ref(0);

/**
 * Lee un `.vcf` por `import_vcf` (que topa el tamaño y la cantidad) y arma la
 * vista previa marcando por `UID` lo que ya está. El resultado se aplica sólo si
 * ésta sigue siendo la lectura vigente (ver [`readSeq`]).
 */
async function leerRuta(ruta: string) {
	readSeq.value += 1;
	const seq = readSeq.value;
	readError.value = '';
	reading.value = true;
	try {
		const leidas = await invoke<Contact[]>('import_vcf', { ruta });
		// Llegó tarde: otra lectura más nueva ya está en curso, o el diálogo se
		// cerró. No se toca la vista previa actual.
		if (seq !== readSeq.value) {
			return;
		}
		entries.value = markExisting(leidas, props.existing);
		// Las nuevas entran por defecto; las que ya están, no: importar no es
		// duplicar sin querer. La persona puede cambiarlo tarjeta por tarjeta.
		picked.value = entries.value.map((entry) => !entry.exists);
		// Una sola libreta queda preseleccionada; con varias, la persona elige.
		targetKey.value = props.addressBooks[0]?.key ?? '';
		step.value = 'preview';
	} catch (error) {
		if (seq !== readSeq.value) {
			return;
		}
		readError.value = importReadErrorText(t, String(error));
		// Una lectura que falló no deja la ruta como «ya leída»: si la misma
		// vuelve a llegar —un reintento del «abrir con»—, tiene que releerse.
		lastReadPath.value = null;
	} finally {
		if (seq === readSeq.value) {
			reading.value = false;
		}
	}
}

/**
 * Abre el diálogo del sistema para elegir un `.vcf` y lo lee con `leerRuta`.
 * Si la persona cancela el diálogo, no pasa nada.
 */
async function elegirArchivo() {
	readError.value = '';
	const elegido = await pickImportFile(t, 'vCard', 'vcf');
	if (elegido.kind === 'cancelled') {
		return;
	}
	if (elegido.kind === 'error') {
		readError.value = elegido.message;
		return;
	}
	await leerRuta(elegido.ruta);
}

/** Elige o quita todas de una vez. */
function alternarTodas() {
	const siguiente = !todasElegidas.value;
	picked.value = entries.value.map(() => siguiente);
}

/** Un renglón corto bajo el nombre: el primer correo o teléfono de la tarjeta. */
function detalle(contact: Contact): string {
	return contact.emails[0]?.value || contact.phones[0]?.value || '';
}

function importar() {
	const book = targetBook.value;
	if (!book || elegidas.value.length === 0 || props.importing) {
		return;
	}
	emit('submit', {
		accountId: book.accountId,
		addressBookId: book.id,
		contacts: elegidas.value,
	});
}

// Cada apertura empieza de cero: una importación anterior no deja su vista
// previa. Si además llegó una ruta entrante, se lee enseguida y se salta el
// paso de elegir archivo (el reinicio corre antes y `leerRuta` lo lleva a
// `preview`).
watch(
	() => [props.open, props.incomingPath] as const,
	([abierto, ruta], [abiertoAntes]) => {
		if (!abierto) {
			lastReadPath.value = null;
			return;
		}
		const newPath = ruta && ruta !== lastReadPath.value ? ruta : null;
		if (!abiertoAntes || newPath) {
			step.value = 'pick';
			entries.value = [];
			picked.value = [];
			targetKey.value = '';
			readError.value = '';
			reading.value = false;
		}
		if (newPath) {
			lastReadPath.value = newPath;
			void leerRuta(newPath);
		}
	}
);
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent size="wide">
      <DialogHeader closable :close-label="t('form.cancel')">
        <DialogTitle>{{ t('importar.titulo') }}</DialogTitle>
      </DialogHeader>

      <DialogBody>
        <!-- Paso 1: elegir el archivo. -->
        <div v-if="step === 'pick'" class="flex flex-col gap-3">
          <p class="text-body-s text-tx-muted">{{ t('importar.explicacion') }}</p>
          <div>
            <ActionButton
              variant="primary"
              icon="document-open"
              icon-type="symbol"
              :loading="reading"
              :label="t('importar.elegirArchivo')"
              v-bind="{ 'data-testid': 'import-choose' }"
              @click="elegirArchivo()" />
          </div>
          <p v-if="readError" class="text-body-s text-status-error" role="alert">
            {{ readError }}
          </p>
        </div>

        <!-- Paso 2: elegir la libreta y revisar qué entra. -->
        <div v-else class="flex flex-col gap-3">
          <SelectField
            v-model="targetKey"
            :label="t('importar.libreta')"
            :options="bookOptions" />

          <div class="flex items-center justify-between gap-2">
            <Checkbox
              :model-value="todasElegidas"
              :indeterminate="algunasElegidas && !todasElegidas"
              :label="t('importar.elegirTodas')"
              v-bind="{ 'data-testid': 'import-all' }"
              @update:model-value="alternarTodas()" />
            <span class="text-body-s text-tx-muted">
              {{ interpolar(t('importar.resumen'), elegidas.length, entries.length) }}
            </span>
          </div>

          <div class="max-h-80 overflow-y-auto">
            <ul class="flex flex-col gap-1">
              <li v-for="(entry, index) in entries" :key="index">
                <ListRow
                  :title="entry.contact.name || t('lista.sinNombre')"
                  :description="detalle(entry.contact)"
                  truncate>
                  <template #leading>
                    <Checkbox
                      :model-value="picked[index]"
                      hide-label
                      :label="entry.contact.name || t('lista.sinNombre')"
                      @update:model-value="(value: boolean) => (picked[index] = value)" />
                  </template>
                  <template v-if="entry.exists" #trailing>
                    <Badge tone="warning" :label="t('importar.yaExiste')" />
                  </template>
                </ListRow>
              </li>
            </ul>
          </div>

          <p v-if="yaExisten > 0" class="text-body-s text-tx-muted">
            {{ interpolar(t('importar.yaExistenAviso'), yaExisten) }}
          </p>
        </div>
      </DialogBody>

      <DialogFooter>
        <ActionButton
          variant="secondary"
          :label="t('form.cancel')"
          @click="emit('update:open', false)" />
        <ActionButton
          v-if="step === 'preview'"
          variant="primary"
          icon="document-import"
          icon-type="symbol"
          :disabled="!puedeImportar"
          :loading="importing"
          :label="t('importar.importar')"
          v-bind="{ 'data-testid': 'import-confirm' }"
          @click="importar()" />
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
