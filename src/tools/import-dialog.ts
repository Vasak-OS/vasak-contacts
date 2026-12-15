import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { interpolar } from '@/tools/interpolar';

/** La función de traducción de `useI18n`, acotada a lo que acá se usa. */
type Translate = (key: string) => string;

/** El resultado de pedir un archivo: se eligió uno, se canceló, o el diálogo falló. */
export type FilePick =
	{ kind: 'picked'; ruta: string } | { kind: 'cancelled' } | { kind: 'error'; message: string };

/**
 * Abre el diálogo del sistema para elegir un único archivo del tipo dado y
 * resuelve qué pasó: la ruta elegida, la cancelación, o el error del propio
 * diálogo ya traducido. Lo comparten los diálogos de importar (`.vcf` y CSV),
 * que sólo cambian el tipo de archivo y qué hacen después con la ruta.
 */
export async function pickImportFile(
	t: Translate,
	name: string,
	extension: string
): Promise<FilePick> {
	try {
		const elegido = await openFileDialog({
			multiple: false,
			directory: false,
			filters: [{ name, extensions: [extension] }],
		});
		const ruta = Array.isArray(elegido) ? (elegido[0] ?? null) : elegido;
		return ruta ? { kind: 'picked', ruta } : { kind: 'cancelled' };
	} catch (error) {
		return { kind: 'error', message: interpolar(t('importar.error'), String(error)) };
	}
}

/**
 * Traduce la marca estable que devuelve el backend al leer un archivo. Las
 * marcas que un formato no emite nunca no estorban: sólo no ocurren.
 */
export function importReadErrorText(t: Translate, mark: string): string {
	switch (mark) {
		case 'import-file-too-large':
			return t('importar.archivoGrande');
		case 'import-too-many':
			return t('importar.demasiados');
		case 'import-no-cards':
			return t('importar.vacio');
		default:
			return interpolar(t('importar.error'), mark);
	}
}
