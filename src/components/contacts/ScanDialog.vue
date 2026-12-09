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
} from '@vasakgroup/vue-libvasak';
import { onBeforeUnmount, ref, watch } from 'vue';
import type { Contact } from '@/tools/address-book';
import { scanErrorKey, scanVcardQr } from '@/tools/scan';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
	'update:open': [open: boolean];
	/** Se leyó una tarjeta: se abre el formulario con ella para revisar y guardar. */
	scanned: [contact: Contact];
}>();

const { t } = useI18n();

const video = ref<HTMLVideoElement>();
const canvas = ref<HTMLCanvasElement>();
const fileInput = ref<HTMLInputElement>();

/** Mensaje cuando la cámara no se pudo abrir; igual se puede elegir una imagen. */
const cameraError = ref('');
/** Mensaje del último intento con una imagen elegida (no hubo código, etc.). */
const fileError = ref('');

/**
 * El flujo de la cámara y el reloj que mira cuadro a cuadro. Fuera de `ref` a
 * propósito: no son estado de la vista, son recursos que hay que soltar.
 */
let stream: MediaStream | null = null;
let timer: number | undefined;
/** Un cuadro a la vez: no se manda el siguiente hasta que el programa contesta. */
let busy = false;

/**
 * Los bytes JPEG del cuadro actual del video, o `null` si todavía no hay imagen.
 * Dibuja el cuadro en un lienzo del tamaño del video y lo exporta.
 */
async function frameBytes(): Promise<Uint8Array | null> {
	const v = video.value;
	const c = canvas.value;
	if (!v || !c || !v.videoWidth || !v.videoHeight) {
		return null;
	}
	c.width = v.videoWidth;
	c.height = v.videoHeight;
	const ctx = c.getContext('2d');
	if (!ctx) {
		return null;
	}
	ctx.drawImage(v, 0, 0, c.width, c.height);
	const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/jpeg', 0.8));
	return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/** Mira el cuadro actual; si trae una tarjeta, termina. */
async function tick() {
	if (busy) {
		return;
	}
	busy = true;
	try {
		const bytes = await frameBytes();
		if (bytes) {
			finish(await scanVcardQr(bytes));
		}
	} catch {
		// Cualquier fallo cuadro a cuadro —no había código, no era una tarjeta, un
		// cuadro raro del codec— es normal mientras la cámara todavía no apunta
		// bien: no se frena, el siguiente cuadro vuelve a intentar.
	} finally {
		busy = false;
	}
}

async function startCamera() {
	cameraError.value = '';
	if (!navigator.mediaDevices?.getUserMedia) {
		cameraError.value = t('scan.noCamera');
		return;
	}
	try {
		stream = await navigator.mediaDevices.getUserMedia({
			video: { facingMode: 'environment' },
		});
		if (video.value) {
			video.value.srcObject = stream;
			await video.value.play();
		}
		timer = window.setInterval(tick, 350);
	} catch {
		cameraError.value = t('scan.noCamera');
	}
}

/** Suelta la cámara y para el reloj. Se llama al cerrar y al desmontar. */
function stopCamera() {
	if (timer !== undefined) {
		clearInterval(timer);
		timer = undefined;
	}
	for (const track of stream?.getTracks() ?? []) {
		track.stop();
	}
	stream = null;
	if (video.value) {
		video.value.srcObject = null;
	}
}

function finish(contact: Contact) {
	stopCamera();
	emit('scanned', contact);
	emit('update:open', false);
}

/** Lee una imagen que la persona eligió. A diferencia de la cámara, acá «no
 *  había código» sí es un error que mostrar: la eligió para esto. */
async function onFile(event: Event) {
	const file = (event.target as HTMLInputElement).files?.[0];
	// El mismo archivo se puede volver a elegir: sin esto, `change` no vuelve a
	// dispararse.
	(event.target as HTMLInputElement).value = '';
	if (!file) {
		return;
	}
	fileError.value = '';
	try {
		const bytes = new Uint8Array(await file.arrayBuffer());
		finish(await scanVcardQr(bytes));
	} catch (error) {
		fileError.value = t(scanErrorKey(error));
	}
}

watch(
	() => props.open,
	(open) => {
		fileError.value = '';
		if (open) {
			// `flush: 'post'`: el `<video>` recién existe cuando el diálogo se
			// dibujó, así que esto corre después del render y no antes.
			startCamera();
		} else {
			stopCamera();
		}
	},
	{ flush: 'post' }
);

onBeforeUnmount(stopCamera);
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent size="wide">
      <DialogHeader closable :close-label="t('form.cancel')">
        <DialogTitle>{{ t('scan.title') }}</DialogTitle>
      </DialogHeader>

      <DialogBody>
        <div class="flex flex-col gap-3">
          <p class="text-body-s text-tx-muted">{{ t('scan.explain') }}</p>

          <!-- El video de la cámara. Si no se pudo abrir, en su lugar va el
               motivo y queda «Elegir imagen». El lienzo saca los cuadros y no se
               ve. -->
          <div
            v-if="!cameraError"
            class="aspect-video w-full overflow-hidden rounded-corner-m bg-ui-surface/70">
            <!-- eslint-disable-next-line vuejs-accessibility/media-has-caption -->
            <video
              ref="video"
              class="h-full w-full object-cover"
              autoplay
              playsinline
              muted
              :aria-label="t('scan.cameraAlt')"
              data-testid="scan-video" />
          </div>
          <p v-else class="text-body-s text-tx-muted" role="status" data-testid="scan-camera-error">
            {{ cameraError }}
          </p>

          <canvas ref="canvas" class="hidden" />

          <p v-if="fileError" class="text-body-s text-status-error" role="alert">{{ fileError }}</p>
        </div>
      </DialogBody>

      <DialogFooter>
        <ActionButton
          variant="secondary"
          :label="t('scan.close')"
          @click="emit('update:open', false)" />
        <ActionButton
          variant="primary"
          icon="insert-image"
          icon-type="symbol"
          :label="t('scan.fromImage')"
          @click="fileInput?.click()" />
        <!-- El selector del sistema, oculto: lo abre el botón de arriba. -->
        <input
          ref="fileInput"
          type="file"
          accept="image/png,image/jpeg"
          class="hidden"
          data-testid="scan-file"
          @change="onFile" />
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
