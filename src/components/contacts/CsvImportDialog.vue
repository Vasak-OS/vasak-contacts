<script lang="ts" setup>
import { invoke } from '@tauri-apps/api/core';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { useI18n } from '@vasakgroup/tauri-plugin-i18n';
import {
	ActionButton,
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
import type { ContactFormState } from '@/tools/contact-patch';
import {
	detectMapping,
	FIELD_KEYS,
	type FieldKey,
	parseCsv,
	rowsToFormStates,
} from '@/tools/csv-import';
import { interpolar } from '@/tools/interpolar';
import type { AddressBook } from '@/tools/library-filter';

const props = defineProps<{
	open: boolean;
	/** Las libretas donde se puede importar, para elegir el destino. */
	addressBooks: AddressBook[];
	/** Mientras el padre escribe: desactiva el botón y gira el primario. */
	importing?: boolean;
}>();

const emit = defineEmits<{
	'update:open': [open: boolean];
	/** Importar lo elegido: el padre arma los parches y escribe por `save_contact`. */
	submit: [value: { accountId: string; addressBookId: string; states: ContactFormState[] }];
}>();

const { t } = useI18n();

/** `pick`: elegir el archivo. `map`: confirmar el mapeo de columnas y qué entra. */
const step = ref<'pick' | 'map'>('pick');
/** Los encabezados del CSV, en orden. */
const headers = ref<string[]>([]);
/** Las filas de datos (sin el encabezado). */
const dataRows = ref<string[][]>([]);
/** A qué campo va cada columna, por su índice. Se detecta solo y se puede cambiar. */
const columnTargets = ref<FieldKey[]>([]);
/** Qué contactos entran, uno por fila resultante. */
const picked = ref<boolean[]>([]);
/** La libreta elegida, como `AddressBook.key`. */
const targetKey = ref('');
/** El motivo cuando no se pudo leer el archivo, ya traducido. */
const readError = ref('');
/** Mientras se lee el archivo elegido. */
const reading = ref(false);

/** Las opciones del desplegable de cada columna: a qué campo mandarla. */
const fieldOptions = computed<SelectOption<FieldKey>[]>(() =>
	FIELD_KEYS.map((key) => ({ value: key, label: t(`csv.campo.${key}`) }))
);
/** Las libretas para el desplegable de destino. */
const bookOptions = computed<SelectOption<string>[]>(() =>
	props.addressBooks.map((book) => ({ value: book.key, label: book.name }))
);
const targetBook = computed(
	() => props.addressBooks.find((book) => book.key === targetKey.value) ?? null
);

/** Los contactos que salen del mapeo actual. Se recalcula al cambiar una columna. */
const resultStates = computed(() => rowsToFormStates(dataRows.value, columnTargets.value));
/** Los elegidos para importar. */
const elegidos = computed(() => resultStates.value.filter((_, index) => picked.value[index]));
const puedeImportar = computed(
	() => !props.importing && targetBook.value !== null && elegidos.value.length > 0
);
const todosElegidos = computed(
	() => resultStates.value.length > 0 && picked.value.every((value) => value)
);
const algunosElegidos = computed(() => picked.value.some((value) => value));

/** Mantiene `picked` del largo de las filas resultantes cuando cambia el mapeo. */
watch(resultStates, (states) => {
	picked.value = states.map(() => true);
});

/** La marca estable del backend, al texto traducido. */
function readErrorText(mark: string): string {
	switch (mark) {
		case 'import-file-too-large':
			return t('importar.archivoGrande');
		default:
			return interpolar(t('importar.error'), mark);
	}
}

/**
 * Abre el diálogo del sistema para elegir un `.csv`, lo lee por `read_csv` (que
 * topa el tamaño y lo decodifica a UTF-8), lo parsea y propone el mapeo de
 * columnas según sus encabezados. Si la persona cancela, no pasa nada.
 */
async function elegirArchivo() {
	readError.value = '';
	let ruta: string | null;
	try {
		const elegido = await openFileDialog({
			multiple: false,
			directory: false,
			filters: [{ name: 'CSV', extensions: ['csv'] }],
		});
		ruta = Array.isArray(elegido) ? (elegido[0] ?? null) : elegido;
	} catch (error) {
		readError.value = interpolar(t('importar.error'), String(error));
		return;
	}
	if (!ruta) {
		return;
	}
	reading.value = true;
	try {
		const texto = await invoke<string>('read_csv', { ruta });
		const filas = parseCsv(texto);
		// La primera fila son los encabezados; el resto, los datos. Sin datos no hay
		// nada que importar.
		if (filas.length < 2) {
			readError.value = t('importar.vacio');
			return;
		}
		headers.value = filas[0];
		dataRows.value = filas.slice(1);
		columnTargets.value = detectMapping(headers.value);
		targetKey.value = props.addressBooks[0]?.key ?? '';
		step.value = 'map';
	} catch (error) {
		readError.value = readErrorText(String(error));
	} finally {
		reading.value = false;
	}
}

/** Cambia a qué campo va una columna. */
function setTarget(index: number, field: FieldKey) {
	const next = [...columnTargets.value];
	next[index] = field;
	columnTargets.value = next;
}

/** Elige o quita todos los contactos de una vez. */
function alternarTodos() {
	const siguiente = !todosElegidos.value;
	picked.value = resultStates.value.map(() => siguiente);
}

/** Un renglón corto bajo el nombre: el primer correo o teléfono. */
function detalle(state: ContactFormState): string {
	return state.emails[0]?.value || state.phones[0]?.value || '';
}

function importar() {
	const book = targetBook.value;
	if (!book || elegidos.value.length === 0 || props.importing) {
		return;
	}
	emit('submit', {
		accountId: book.accountId,
		addressBookId: book.id,
		states: elegidos.value,
	});
}

// Cada apertura empieza de cero.
watch(
	() => props.open,
	(abierto) => {
		if (abierto) {
			step.value = 'pick';
			headers.value = [];
			dataRows.value = [];
			columnTargets.value = [];
			picked.value = [];
			targetKey.value = '';
			readError.value = '';
			reading.value = false;
		}
	}
);
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent size="wide">
      <DialogHeader closable :close-label="t('form.cancel')">
        <DialogTitle>{{ t('csv.titulo') }}</DialogTitle>
      </DialogHeader>

      <DialogBody>
        <!-- Paso 1: elegir el archivo. -->
        <div v-if="step === 'pick'" class="flex flex-col gap-3">
          <p class="text-body-s text-tx-muted">{{ t('csv.explicacion') }}</p>
          <div>
            <ActionButton
              variant="primary"
              icon="document-open"
              icon-type="symbol"
              :loading="reading"
              :label="t('importar.elegirArchivo')"
              v-bind="{ 'data-testid': 'csv-choose' }"
              @click="elegirArchivo()" />
          </div>
          <p v-if="readError" class="text-body-s text-status-error" role="alert">
            {{ readError }}
          </p>
        </div>

        <!-- Paso 2: confirmar el mapeo de columnas y revisar qué entra. -->
        <div v-else class="flex flex-col gap-4">
          <div class="flex flex-col gap-2">
            <p class="text-body-s text-tx-muted">{{ t('csv.mapeoExplicacion') }}</p>
            <div class="max-h-56 overflow-y-auto">
              <ul class="flex flex-col gap-2">
                <li
                  v-for="(header, index) in headers"
                  :key="index"
                  class="flex items-center justify-between gap-3">
                  <span class="truncate text-body-s" :title="header">
                    {{ header || t('csv.columnaSinNombre') }}
                  </span>
                  <div class="shrink-0">
                    <SelectField
                      :model-value="columnTargets[index]"
                      :options="fieldOptions"
                      @update:model-value="(value: FieldKey) => setTarget(index, value)" />
                  </div>
                </li>
              </ul>
            </div>
          </div>

          <SelectField
            v-model="targetKey"
            :label="t('importar.libreta')"
            :options="bookOptions" />

          <div class="flex flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <Checkbox
                :model-value="todosElegidos"
                :indeterminate="algunosElegidos && !todosElegidos"
                :label="t('importar.elegirTodas')"
                v-bind="{ 'data-testid': 'csv-all' }"
                @update:model-value="alternarTodos()" />
              <span class="text-body-s text-tx-muted">
                {{ interpolar(t('importar.resumen'), elegidos.length, resultStates.length) }}
              </span>
            </div>

            <div class="max-h-56 overflow-y-auto">
              <ul class="flex flex-col gap-1">
                <li v-for="(state, index) in resultStates" :key="index">
                  <ListRow
                    :title="state.fullName || t('lista.sinNombre')"
                    :description="detalle(state)"
                    truncate>
                    <template #leading>
                      <Checkbox
                        :model-value="picked[index]"
                        hide-label
                        :label="state.fullName || t('lista.sinNombre')"
                        @update:model-value="(value: boolean) => (picked[index] = value)" />
                    </template>
                  </ListRow>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </DialogBody>

      <DialogFooter>
        <ActionButton
          variant="secondary"
          :label="t('form.cancel')"
          @click="emit('update:open', false)" />
        <ActionButton
          v-if="step === 'map'"
          variant="primary"
          icon="document-import"
          icon-type="symbol"
          :disabled="!puedeImportar"
          :loading="importing"
          :label="t('importar.importar')"
          v-bind="{ 'data-testid': 'csv-confirm' }"
          @click="importar()" />
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
