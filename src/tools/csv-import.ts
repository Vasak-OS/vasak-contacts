/**
 * Importar contactos de un CSV (vasak-contacts#9), aparte de la ventana y sin
 * nada de Vue: parsear el CSV, **mapear columnas a campos**, y arreglar los
 * teléfonos que una planilla rompió. La pantalla de confirmación del mapeo
 * (`CsvImportDialog.vue`) es fina y delega acá.
 *
 * Un CSV no tiene formato fijo: cada programa pone las columnas que quiere. Por
 * eso importar no es «leer un CSV», es decir qué columna alimenta a qué campo.
 * Se detectan solos los encabezados de Google Contacts y de Outlook, y la
 * persona confirma o corrige antes de escribir. Lo que se importa es lo que el
 * almacén sabe guardar (ver `import-vcf.ts`): nombre, organización, nota,
 * correos, teléfonos y direcciones.
 */

import type { ContactFormState } from './contact-patch';
import { emptyAddress } from './contact-patch';

/**
 * A qué campo va una columna del CSV. `ignore` es «no la importes». El nombre se
 * puede dar entero (`name`) o partido (`firstName`/`lastName`), que es como lo
 * exportan Google y Outlook; la dirección va en sus partes.
 */
export type FieldKey =
	| 'ignore'
	| 'name'
	| 'firstName'
	| 'lastName'
	| 'organization'
	| 'note'
	| 'email'
	| 'phone'
	| 'addressStreet'
	| 'addressCity'
	| 'addressRegion'
	| 'addressPostalCode'
	| 'addressCountry';

/** Los campos que la persona puede elegir en el desplegable de cada columna. */
export const FIELD_KEYS: FieldKey[] = [
	'ignore',
	'name',
	'firstName',
	'lastName',
	'organization',
	'note',
	'email',
	'phone',
	'addressStreet',
	'addressCity',
	'addressRegion',
	'addressPostalCode',
	'addressCountry',
];

/**
 * El tope de filas de datos de un CSV, en paralelo al tope de tarjetas del `.vcf`
 * (`MAX_IMPORT_CARDS` en `import.rs`). Un CSV de pocos megabytes puede traer
 * cientos de miles de filas —un `Name` y dos millones de `A` entran en 4 MB—, y
 * la vista previa dibuja una fila con su casilla por cada una: más que esto no es
 * una lista que alguien pueda revisar y agota la memoria de la ventana antes de
 * que la persona pueda achicar la selección. Se rechaza antes de armar la previa.
 */
export const MAX_IMPORT_ROWS = 10_000;

/**
 * Parsea un CSV a filas de celdas, según RFC 4180.
 *
 * Entrecomillado doble: una celda puede ir entre comillas y traer comas, saltos
 * de línea y comillas dobladas adentro. Fuera de comillas, la coma separa celdas
 * y el salto (`\n`, con `\r\n` tratado igual) separa filas. Una comilla dentro de
 * una celda entrecomillada que no es el cierre ni una doblada se toma literal, en
 * vez de abortar: un CSV de una planilla real no siempre está perfecto y perder
 * todo por una comilla suelta es peor que leer una celda de más.
 *
 * Las filas totalmente vacías —una línea en blanco al final, típica— se
 * descartan: no son un contacto.
 */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let inQuotes = false;
	let i = 0;

	const pushField = () => {
		row.push(field);
		field = '';
	};
	const pushRow = () => {
		pushField();
		// Una fila con una sola celda vacía es una línea en blanco: no es un contacto.
		if (!(row.length === 1 && row[0] === '')) {
			rows.push(row);
		}
		row = [];
	};

	while (i < text.length) {
		const char = text[i];
		if (inQuotes) {
			if (char === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i += 2;
					continue;
				}
				inQuotes = false;
				i += 1;
				continue;
			}
			field += char;
			i += 1;
			continue;
		}
		if (char === '"') {
			inQuotes = true;
			i += 1;
			continue;
		}
		if (char === ',') {
			pushField();
			i += 1;
			continue;
		}
		if (char === '\r') {
			// `\r\n` es un solo salto; un `\r` suelto (Mac viejo) también separa.
			pushRow();
			i += text[i + 1] === '\n' ? 2 : 1;
			continue;
		}
		if (char === '\n') {
			pushRow();
			i += 1;
			continue;
		}
		field += char;
		i += 1;
	}
	// La última fila, si el archivo no termina en salto.
	if (field.length > 0 || row.length > 0) {
		pushRow();
	}
	return rows;
}

/** Normaliza un encabezado para compararlo: sin blancos de más ni mayúsculas. */
function normalizeHeader(header: string): string {
	return header.trim().toLowerCase();
}

/**
 * A qué campo apunta un encabezado, reconociendo los de Google Contacts y los de
 * Outlook. Lo que no se reconoce queda en `ignore`, para que la persona lo
 * asigne a mano si quiere.
 *
 * Detalles que muerden:
 * - Google exporta `E-mail 1 - Type` **y** `E-mail 1 - Value`: sólo el valor es
 *   un correo; el tipo es la etiqueta, no el dato. Por eso se excluye `type`,
 *   `label` y el `display name` de Outlook.
 * - Outlook exporta los teléfonos sueltos (`Business Phone`, `Home Phone`), sin
 *   `Value`; Google como `Phone 1 - Value`. Las dos formas cuentan.
 */
export function detectField(header: string): FieldKey {
	const value = normalizeHeader(header);
	if (value.length === 0) {
		return 'ignore';
	}

	// Correo: algo de «e-mail», pero no el tipo, la etiqueta ni el nombre para
	// mostrar de Outlook.
	if (/e-?mail/.test(value) && !/\b(type|label)\b|display|name/.test(value)) {
		return 'email';
	}
	// Teléfono: algo de «phone», pero no su tipo ni su etiqueta.
	if (/phone/.test(value) && !/\b(type|label)\b/.test(value)) {
		return 'phone';
	}

	// Dirección, por partes. Antes que el nombre, porque «Business Street» no es
	// un nombre.
	if (/street|address 1 - street/.test(value)) return 'addressStreet';
	if (/\bcity\b/.test(value)) return 'addressCity';
	// `country` antes que `region`: Outlook exporta «Business Country/Region», que
	// trae las dos palabras, y es un país, no una provincia.
	if (/country/.test(value)) return 'addressCountry';
	if (/\b(region|state|province)\b/.test(value)) return 'addressRegion';
	if (/postal|zip/.test(value)) return 'addressPostalCode';

	// Nombre: entero o partido.
	if (/\b(given name|first name)\b/.test(value)) return 'firstName';
	if (/\b(family name|last name|surname)\b/.test(value)) return 'lastName';
	if (/^(name|display name|full name|formatted name)$/.test(value)) return 'name';

	// Organización: sólo el nombre. Google exporta además «Organization 1 - Title»,
	// «- Department», «- Symbol», «- Location», «- Job Description»: metadatos de la
	// organización que no son su nombre y no deben entrar como tal.
	if (
		/\b(organization|company)\b/.test(value) &&
		!/type|label|department|yomi|title|symbol|location|job/.test(value)
	) {
		return 'organization';
	}
	if (/^notes?$/.test(value)) return 'note';

	return 'ignore';
}

/** El mapeo que se propone para un CSV: a qué campo va cada columna, por su encabezado. */
export function detectMapping(headers: string[]): FieldKey[] {
	return headers.map(detectField);
}

/**
 * Cuántos ceros, como mucho, se generan al expandir una notación científica.
 *
 * Un teléfono real no pasa de unos veinte dígitos. Un exponente disparatado
 * (`1E1000000000`, o uno tan largo que `Number` lo vuelve `Infinity`) pediría
 * miles de millones de ceros y `String.repeat` tiraría `RangeError` —y encima
 * fuera del try/catch de la lectura, en el watcher de la vista previa—. Si la
 * expansión no cabe en un teléfono, no se expande: se deja el valor como vino.
 */
const MAX_PHONE_ZEROS = 40;

/** Saca el `.0…` de cola que una planilla le pega a un entero (`1234.0` → `1234`). */
function stripTrailingZeroDecimal(value: string): string {
	const match = /^([+-]?\d+)\.0+$/.exec(value);
	return match ? match[1] : value;
}

/**
 * Arregla un teléfono que una planilla trató como número.
 *
 * Excel y Google Sheets, si una celda «parece» un número, la guardan como
 * número: un teléfono largo sale en **notación científica** (`5.491155E+11`), uno
 * con `.0` pegado (`1155551234.0`), y a los que empiezan con `+` o `0` les comen
 * el signo y los ceros. Lo que se puede, se reconstruye; lo que no, no se
 * empeora:
 *
 * - La notación científica se expande al número entero completo, con cuidado de
 *   **no** pasar por `Number`: un teléfono tiene más de quince dígitos y `Number`
 *   los redondea, cambiando el final del número. Una expansión absurda (ver
 *   `MAX_PHONE_ZEROS`) no se intenta: se devuelve el valor tal cual.
 * - El `.0` (y `.00…`) de cola se saca —también el que deja la expansión
 *   (`1.15E+9` → `1155551234.0` → `1155551234`)—: es la parte decimal que la
 *   planilla agregó, no del teléfono.
 * - Un teléfono que ya está bien —con `+`, espacios, guiones o paréntesis— se
 *   deja tal cual: no se tocan los que la planilla no rompió.
 *
 * Los ceros a la izquierda comidos no se pueden recuperar —el dato ya no está—,
 * así que no se inventan: se preserva lo que haya.
 */
export function fixPhone(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		return '';
	}

	// Notación científica: signo, parte entera, parte decimal opcional, exponente.
	const scientific = /^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(trimmed);
	if (scientific) {
		const [, sign, intPart, fracPart = '', expText] = scientific;
		const exp = Number(expText);
		const digits = intPart + fracPart;
		// Dónde cae la coma decimal en `digits` después de correrla por el exponente.
		const point = intPart.length + exp;
		// Cuántos ceros habría que generar. Si no cabe en un teléfono, no se expande.
		const zeros = point >= digits.length ? point - digits.length : point <= 0 ? -point : 0;
		if (!Number.isFinite(exp) || zeros > MAX_PHONE_ZEROS) {
			return trimmed;
		}
		let out: string;
		if (point >= digits.length) {
			// Entero: se completa con ceros. Es el caso de un teléfono.
			out = digits + '0'.repeat(point - digits.length);
		} else if (point <= 0) {
			out = `0.${'0'.repeat(-point)}${digits}`;
		} else {
			out = `${digits.slice(0, point)}.${digits.slice(point)}`;
		}
		return stripTrailingZeroDecimal(sign + out);
	}

	// `1155551234.0` → `1155551234`: el `.0…` lo agregó la planilla.
	return stripTrailingZeroDecimal(trimmed);
}

/** La celda de la columna `index` de una fila, recortada; vacía si no existe. */
function cell(row: string[], index: number): string {
	return (row[index] ?? '').trim();
}

/** El primer valor no vacío de las columnas que apuntan a `field`. */
function firstOf(row: string[], mapping: FieldKey[], field: FieldKey): string {
	for (let i = 0; i < mapping.length; i++) {
		if (mapping[i] === field) {
			const value = cell(row, i);
			if (value.length > 0) {
				return value;
			}
		}
	}
	return '';
}

/** Todos los valores no vacíos de las columnas que apuntan a `field`, en orden. */
function allOf(row: string[], mapping: FieldKey[], field: FieldKey): string[] {
	const values: string[] = [];
	for (let i = 0; i < mapping.length; i++) {
		if (mapping[i] === field) {
			const value = cell(row, i);
			if (value.length > 0) {
				values.push(value);
			}
		}
	}
	return values;
}

/** El nombre de una fila: la columna de nombre entero, o el nombre y el apellido juntos. */
function nameOf(row: string[], mapping: FieldKey[]): string {
	const whole = firstOf(row, mapping, 'name');
	if (whole.length > 0) {
		return whole;
	}
	return [firstOf(row, mapping, 'firstName'), firstOf(row, mapping, 'lastName')]
		.filter((part) => part.length > 0)
		.join(' ');
}

/** Las columnas que arman una dirección. */
const ADDRESS_FIELDS: FieldKey[] = [
	'addressStreet',
	'addressCity',
	'addressRegion',
	'addressPostalCode',
	'addressCountry',
];

/** Pone el valor de un componente de dirección en su campo del `Address`. */
function setAddressPart(
	address: ContactFormState['addresses'][number],
	field: FieldKey,
	value: string
): void {
	switch (field) {
		case 'addressStreet':
			address.street = value;
			break;
		case 'addressCity':
			address.locality = value;
			break;
		case 'addressRegion':
			address.region = value;
			break;
		case 'addressPostalCode':
			address.postal_code = value;
			break;
		case 'addressCountry':
			address.country = value;
			break;
	}
}

/**
 * Las direcciones de una fila, una por grupo de columnas.
 *
 * Un CSV de Outlook trae dos bloques de dirección (negocio y casa) y Google
 * puede traer «Address 1» y «Address 2»: varias columnas caen en el mismo
 * componente (dos «Street», dos «City»). Tomar el primer no vacío de cada
 * componente por separado mezclaría la calle de una dirección con la ciudad de
 * otra. En cambio, cuando un componente se repite empieza un grupo nuevo, así
 * cada dirección sale coherente, de un solo bloque de origen; nunca se completa
 * una parte faltante con la de otro grupo. Un grupo sin ninguna parte no se emite.
 */
function addressesOf(row: string[], mapping: FieldKey[]): ContactFormState['addresses'] {
	const addresses: ContactFormState['addresses'] = [];
	let current = emptyAddress('');
	let seen = new Set<FieldKey>();
	let hasSomething = false;
	const flush = () => {
		if (hasSomething) {
			addresses.push(current);
		}
		current = emptyAddress('');
		seen = new Set();
		hasSomething = false;
	};
	for (let i = 0; i < mapping.length; i++) {
		const field = mapping[i];
		if (!ADDRESS_FIELDS.includes(field)) {
			continue;
		}
		// El mismo componente otra vez: es otra dirección.
		if (seen.has(field)) {
			flush();
		}
		seen.add(field);
		const value = cell(row, i);
		if (value.length === 0) {
			continue;
		}
		setAddressPart(current, field, value);
		hasSomething = true;
	}
	flush();
	return addresses;
}

/**
 * Las filas de datos a estados de formulario, según el mapeo de columnas.
 *
 * Una por fila, con los teléfonos ya arreglados (`fixPhone`). Se descartan las
 * filas que no dejan **nada** que escribir —sin nombre, sin correo y sin
 * teléfono—: una línea en blanco o una fila de puras columnas ignoradas no es un
 * contacto, y el almacén pide al menos un nombre. Las relaciones no se mapean
 * desde un CSV, así que quedan vacías.
 */
export function rowsToFormStates(rows: string[][], mapping: FieldKey[]): ContactFormState[] {
	const states: ContactFormState[] = [];
	for (const row of rows) {
		const fullName = nameOf(row, mapping);
		const emails = allOf(row, mapping, 'email').map((value) => ({ label: '', value }));
		const phones = allOf(row, mapping, 'phone')
			.map((value) => fixPhone(value))
			.filter((value) => value.length > 0)
			.map((value) => ({ label: '', value }));

		if (fullName.length === 0 && emails.length === 0 && phones.length === 0) {
			continue;
		}

		states.push({
			fullName,
			organization: firstOf(row, mapping, 'organization'),
			note: firstOf(row, mapping, 'note'),
			emails,
			phones,
			addresses: addressesOf(row, mapping),
			related: [],
		});
	}
	return states;
}
