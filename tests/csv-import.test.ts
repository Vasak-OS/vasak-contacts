/**
 * Importar contactos de un CSV (vasak-contacts#9): parsear el CSV, detectar las
 * columnas de Google y Outlook, arreglar los teléfonos que una planilla rompió,
 * pasar las filas a estados de formulario y el botón que abre el diálogo.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { ActionButton } from '@vasakgroup/vue-libvasak';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import CsvImportDialog from '@/components/contacts/CsvImportDialog.vue';
import { buildContactPatch } from '@/tools/contact-patch';
import {
	detectField,
	detectMapping,
	type FieldKey,
	fixPhone,
	MAX_IMPORT_ROWS,
	parseCsv,
	rowsToFormStates,
} from '@/tools/csv-import';
import AddressBookView from '@/views/AddressBookView.vue';
import { answerCommand, olvidarTodo } from './dobles';

describe('parseCsv', () => {
	test('separa celdas por coma y filas por salto', () => {
		expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([
			['a', 'b', 'c'],
			['1', '2', '3'],
		]);
	});

	test('una celda entrecomillada con coma adentro queda entera', () => {
		expect(parseCsv('"Pérez, Ana",ana@x.com\n')).toEqual([['Pérez, Ana', 'ana@x.com']]);
	});

	test('las comillas dobladas dan una comilla', () => {
		expect(parseCsv('"dijo ""hola""",x\n')).toEqual([['dijo "hola"', 'x']]);
	});

	test('un salto de línea dentro de comillas queda en UNA celda y no parte la fila', () => {
		const rows = parseCsv('nombre,nota\n"Ana","línea 1\nlínea 2"\nBeto,ok\n');

		expect(rows).toEqual([
			['nombre', 'nota'],
			['Ana', 'línea 1\nlínea 2'],
			['Beto', 'ok'],
		]);
	});

	test('un \\r\\n dentro de comillas se conserva en la celda', () => {
		expect(parseCsv('"a\r\nb",c\r\n')).toEqual([['a\r\nb', 'c']]);
	});

	test('separa filas con \\n, \\r\\n y \\r solo', () => {
		const esperado = [
			['a', 'b'],
			['c', 'd'],
			['e', 'f'],
		];
		expect(parseCsv('a,b\nc,d\ne,f')).toEqual(esperado);
		expect(parseCsv('a,b\r\nc,d\r\ne,f')).toEqual(esperado);
		expect(parseCsv('a,b\rc,d\re,f')).toEqual(esperado);
	});

	test('descarta las líneas en blanco', () => {
		expect(parseCsv('a,b\n\n\r\n1,2\n\n')).toEqual([
			['a', 'b'],
			['1', '2'],
		]);
	});

	test('lee la última fila aunque el archivo no termine en salto', () => {
		expect(parseCsv('a,b\n1,2')).toEqual([
			['a', 'b'],
			['1', '2'],
		]);
	});

	test('conserva las celdas vacías del medio y del final', () => {
		expect(parseCsv('a,,c,\n')).toEqual([['a', '', 'c', '']]);
	});

	test('un texto vacío no da filas', () => {
		expect(parseCsv('')).toEqual([]);
	});
});

describe('detectField', () => {
	const casos: [string, FieldKey][] = [
		// Google
		['Name', 'name'],
		['Given Name', 'firstName'],
		['Family Name', 'lastName'],
		['E-mail 1 - Value', 'email'],
		['E-mail 1 - Type', 'ignore'],
		['Phone 1 - Value', 'phone'],
		['Phone 1 - Type', 'ignore'],
		['Organization 1 - Name', 'organization'],
		['Organization Name', 'organization'],
		['Address 1 - Street', 'addressStreet'],
		['Address 1 - City', 'addressCity'],
		['Address 1 - Region', 'addressRegion'],
		['Address 1 - Postal Code', 'addressPostalCode'],
		['Address 1 - Country', 'addressCountry'],
		['Notes', 'note'],
		// Outlook
		['First Name', 'firstName'],
		['Last Name', 'lastName'],
		['E-mail Address', 'email'],
		['E-mail Display Name', 'ignore'],
		['Business Phone', 'phone'],
		['Home Phone', 'phone'],
		['Mobile Phone', 'phone'],
		['Company', 'organization'],
		['Business Street', 'addressStreet'],
		['Business City', 'addressCity'],
		['Business State', 'addressRegion'],
		['Business Postal Code', 'addressPostalCode'],
		['Business Country/Region', 'addressCountry'],
		// Desconocidos
		['Foo', 'ignore'],
		['', 'ignore'],
		['   ', 'ignore'],
	];

	for (const [encabezado, campo] of casos) {
		test(`«${encabezado}» va a ${campo}`, () => {
			expect(detectField(encabezado)).toBe(campo);
		});
	}

	test('no distingue mayúsculas ni blancos de los bordes', () => {
		expect(detectField('  GIVEN NAME ')).toBe('firstName');
		expect(detectField('e-mail 1 - value')).toBe('email');
		expect(detectField('E-MAIL 1 - TYPE')).toBe('ignore');
		expect(detectField('business phone')).toBe('phone');
	});

	test('detectMapping aplica detectField a cada encabezado, en orden', () => {
		expect(detectMapping(['Given Name', 'E-mail 1 - Type', 'E-mail 1 - Value', 'Foo'])).toEqual([
			'firstName',
			'ignore',
			'email',
			'ignore',
		]);
		expect(detectMapping([])).toEqual([]);
	});
});

describe('detectField: metadatos de la organización', () => {
	for (const encabezado of [
		'Organization 1 - Title',
		'Organization 1 - Department',
		'Organization 1 - Symbol',
		'Organization 1 - Location',
		'Organization 1 - Job Description',
	]) {
		test(`«${encabezado}» no es el nombre de la organización: se ignora`, () => {
			expect(detectField(encabezado)).toBe('ignore');
		});
	}

	for (const encabezado of ['Organization 1 - Name', 'Organization Name', 'Company']) {
		test(`«${encabezado}» sigue yendo a la organización`, () => {
			expect(detectField(encabezado)).toBe('organization');
		});
	}

	test('el cargo de una fila no se toma como su organización', () => {
		const headers = ['Name', 'Organization 1 - Name', 'Organization 1 - Title'];
		const [estado] = rowsToFormStates([['Ana', '', 'Engineer']], detectMapping(headers));

		expect(estado?.organization).toBe('');
	});
});

describe('fixPhone', () => {
	test('la notación científica se expande al entero completo', () => {
		expect(fixPhone('5.49115551234E+11')).toBe('549115551234');
		expect(fixPhone('5.49115551234e+11')).toBe('549115551234');
		expect(fixPhone('5.49115551234E11')).toBe('549115551234');
	});

	test('no pasa por Number: un número de 18 dígitos no pierde ninguno', () => {
		const entrada = '1.23456789012345E+17';
		const salida = fixPhone(entrada);

		expect(salida).toBe('123456789012345000');
		expect(salida).toHaveLength(18);
		// Lo exacto, dígito a dígito: los 15 de la mantisa y tres ceros.
		expect(salida.slice(0, 15)).toBe('123456789012345');
		expect(salida.slice(15)).toBe('000');
	});

	test('un valor que Number redondearía sale exacto', () => {
		// 1.2345678901234567E+17 son 17 cifras significativas: Number no las guarda todas.
		const salida = fixPhone('1.2345678901234567E+17');

		expect(salida).toBe('123456789012345670');
		expect(salida).not.toBe(String(Number('1.2345678901234567E+17')));
	});

	test('saca el .0 que agregó la planilla', () => {
		expect(fixPhone('1155551234.0')).toBe('1155551234');
		expect(fixPhone('123.00')).toBe('123');
	});

	test('un teléfono bien escrito queda igual', () => {
		expect(fixPhone('+54 11 5555-5555')).toBe('+54 11 5555-5555');
		expect(fixPhone('(011) 4444-4444')).toBe('(011) 4444-4444');
		expect(fixPhone('011-4444')).toBe('011-4444');
		expect(fixPhone('0114444')).toBe('0114444');
	});

	test('un número corto sin notación científica ni .0 queda igual', () => {
		expect(fixPhone('4444')).toBe('4444');
		expect(fixPhone('1155551234')).toBe('1155551234');
	});

	test('vacío o blancos da cadena vacía', () => {
		expect(fixPhone('')).toBe('');
		expect(fixPhone('   ')).toBe('');
	});

	test('un exponente disparatado no tira ni se expande: vuelve el valor tal cual', () => {
		expect(() => fixPhone('1E1000000000')).not.toThrow();
		expect(fixPhone('1E1000000000')).toBe('1E1000000000');
		expect(() => fixPhone('1E-1000000000')).not.toThrow();
		expect(fixPhone('1E-1000000000')).toBe('1E-1000000000');
	});

	test('un exponente que Number vuelve Infinity tampoco se expande', () => {
		const entrada = `1E${'9'.repeat(400)}`;

		expect(Number.isFinite(Number(entrada.slice(1).replace('E', '')))).toBe(false);
		expect(() => fixPhone(entrada)).not.toThrow();
		expect(fixPhone(entrada)).toBe(entrada);
		expect(fixPhone(`1E-${'9'.repeat(400)}`)).toBe(`1E-${'9'.repeat(400)}`);
	});

	test('el tope de ceros: 40 se expande y 41 no', () => {
		expect(fixPhone('1E40')).toBe(`1${'0'.repeat(40)}`);
		expect(fixPhone('1E41')).toBe('1E41');
	});

	test('un teléfono en notación científica normal sigue expandiéndose', () => {
		expect(fixPhone('5.491155E+11')).toBe('549115500000');
	});

	test('el .0 que deja la expansión también se saca', () => {
		expect(fixPhone('1.1555512340E+9')).toBe('1155551234');
		expect(fixPhone('1.1555512340E+9')).toBe(fixPhone('1155551234.0'));
	});

	test('un decimal con dígitos distintos de cero no se corrompe', () => {
		expect(fixPhone('1.15E+2')).toBe('115');
		expect(fixPhone('1.155E+2')).toBe('115.5');
		expect(fixPhone('1.05E+1')).toBe('10.5');
		expect(fixPhone('12.50')).toBe('12.50');
	});
});

describe('rowsToFormStates', () => {
	const mapeo = (...campos: FieldKey[]) => campos;

	test('toma el nombre entero de su columna', () => {
		const [estado] = rowsToFormStates([['Ana Pérez']], mapeo('name'));

		expect(estado?.fullName).toBe('Ana Pérez');
	});

	test('junta nombre y apellido con un espacio', () => {
		const [estado] = rowsToFormStates([['Ana', 'Pérez']], mapeo('firstName', 'lastName'));

		expect(estado?.fullName).toBe('Ana Pérez');
	});

	test('con sólo nombre o sólo apellido no deja espacios sobrantes', () => {
		const filas = [
			['Ana', ''],
			['', 'Pérez'],
		];
		const estados = rowsToFormStates(filas, mapeo('firstName', 'lastName'));

		expect(estados.map((e) => e.fullName)).toEqual(['Ana', 'Pérez']);
	});

	test('junta todos los correos y todos los teléfonos, con teléfonos arreglados', () => {
		const [estado] = rowsToFormStates(
			[['Ana', 'a@x.com', 'b@x.com', '5.49115551234E+11', '', '1155551234.0']],
			mapeo('name', 'email', 'email', 'phone', 'phone', 'phone')
		);

		expect(estado?.emails).toEqual([
			{ label: '', value: 'a@x.com' },
			{ label: '', value: 'b@x.com' },
		]);
		expect(estado?.phones).toEqual([
			{ label: '', value: '549115551234' },
			{ label: '', value: '1155551234' },
		]);
	});

	test('organización y nota toman el primer valor no vacío', () => {
		const [estado] = rowsToFormStates(
			[['Ana', '', 'Acme', 'Beta', '', 'nota 1', 'nota 2']],
			mapeo('name', 'organization', 'organization', 'organization', 'note', 'note', 'note')
		);

		expect(estado?.organization).toBe('Acme');
		expect(estado?.note).toBe('nota 1');
	});

	test('arma una sola dirección con las partes que vinieron', () => {
		const [estado] = rowsToFormStates(
			[['Ana', 'Calle 1', 'Rosario', 'Santa Fe', '2000', 'Argentina']],
			mapeo(
				'name',
				'addressStreet',
				'addressCity',
				'addressRegion',
				'addressPostalCode',
				'addressCountry'
			)
		);

		expect(estado?.addresses).toHaveLength(1);
		expect(estado?.addresses[0]).toMatchObject({
			street: 'Calle 1',
			locality: 'Rosario',
			region: 'Santa Fe',
			postal_code: '2000',
			country: 'Argentina',
		});
	});

	test('con una sola parte de dirección igual hay una dirección', () => {
		const [estado] = rowsToFormStates([['Ana', 'Rosario']], mapeo('name', 'addressCity'));

		expect(estado?.addresses).toHaveLength(1);
		expect(estado?.addresses[0]?.locality).toBe('Rosario');
		expect(estado?.addresses[0]?.street).toBe('');
	});

	test('sin ninguna parte de dirección no hay dirección', () => {
		const [estado] = rowsToFormStates(
			[['Ana', '', '']],
			mapeo('name', 'addressStreet', 'addressCity')
		);

		expect(estado?.addresses).toEqual([]);
	});

	test('descarta las filas sin nombre, sin correo y sin teléfono', () => {
		const estados = rowsToFormStates(
			[
				['', '', '', 'ruido'],
				['Ana', '', '', ''],
				['', 'solo@x.com', '', ''],
				['', '', '1155551234', ''],
				['', '', '   ', 'otro ruido'],
			],
			mapeo('name', 'email', 'phone', 'ignore')
		);

		expect(estados.map((e) => e.fullName)).toEqual(['Ana', '', '']);
		expect(estados).toHaveLength(3);
	});

	test('un teléfono que queda vacío tras arreglarlo no cuenta como contacto', () => {
		expect(rowsToFormStates([['  ']], mapeo('phone'))).toEqual([]);
	});

	test('las relaciones quedan siempre vacías y las columnas ignoradas no se usan', () => {
		const [estado] = rowsToFormStates([['Ana', 'secreto']], mapeo('name', 'ignore'));

		expect(estado?.related).toEqual([]);
		expect(JSON.stringify(estado)).not.toContain('secreto');
	});

	test('una fila más corta que el mapeo no rompe', () => {
		const [estado] = rowsToFormStates([['Ana']], mapeo('name', 'email', 'phone'));

		expect(estado?.fullName).toBe('Ana');
		expect(estado?.emails).toEqual([]);
		expect(estado?.phones).toEqual([]);
	});

	test('armado con buildContactPatch en modo crear sale el parche con los campos', () => {
		const csv =
			'Given Name,Family Name,E-mail 1 - Type,E-mail 1 - Value,Phone 1 - Value,Organization 1 - Name,Address 1 - City,Notes\n' +
			'Ana,Pérez,Home,ana@x.com,5.49115551234E+11,Acme,Rosario,"hola, mundo"\n';
		const [encabezado, ...filas] = parseCsv(csv);
		const mapeoDetectado = detectMapping(encabezado ?? []);
		const [estado] = rowsToFormStates(filas, mapeoDetectado);

		const parche = buildContactPatch(estado as NonNullable<typeof estado>, { mode: 'create' });

		expect(parche.full_name).toBe('Ana Pérez');
		expect(parche.organization).toBe('Acme');
		expect(parche.note).toBe('hola, mundo');
		expect(parche.emails).toEqual([{ value: 'ana@x.com' }]);
		expect(parche.phones).toEqual([{ value: '549115551234' }]);
		expect(parche.addresses).toEqual([expect.objectContaining({ city: 'Rosario' })]);
		expect(parche.related).toBeNull();
	});
});

describe('rowsToFormStates: direcciones por grupo de columnas', () => {
	const doble: FieldKey[] = ['name', 'addressStreet', 'addressCity', 'addressStreet', 'addressCity'];

	test('un bloque sin calle y otro completo dan dos direcciones, sin mezclar', () => {
		const [estado] = rowsToFormStates([['Ana', '', 'Worktown', 'Home Rd', 'Hometown']], doble);

		expect(estado?.addresses).toHaveLength(2);
		expect(estado?.addresses[0]).toMatchObject({ street: '', locality: 'Worktown' });
		expect(estado?.addresses[1]).toMatchObject({ street: 'Home Rd', locality: 'Hometown' });
		expect(
			estado?.addresses.some((a) => a.street === 'Home Rd' && a.locality === 'Worktown')
		).toBe(false);
	});

	test('dos bloques completos dan dos direcciones coherentes', () => {
		const [estado] = rowsToFormStates([['Ana', 'Work St', 'Worktown', 'Home Rd', 'Hometown']], doble);

		expect(estado?.addresses.map((a) => [a.street, a.locality])).toEqual([
			['Work St', 'Worktown'],
			['Home Rd', 'Hometown'],
		]);
	});

	test('un solo bloque sigue dando una sola dirección', () => {
		const [estado] = rowsToFormStates(
			[['Ana', 'Calle 1', 'Rosario']],
			['name', 'addressStreet', 'addressCity']
		);

		expect(estado?.addresses).toHaveLength(1);
		expect(estado?.addresses[0]).toMatchObject({ street: 'Calle 1', locality: 'Rosario' });
	});

	test('una fila sin ninguna parte de dirección da la lista vacía', () => {
		const [estado] = rowsToFormStates([['Ana', '', '', '', '']], doble);

		expect(estado?.addresses).toEqual([]);
	});

	test('un grupo vacío intercalado no emite una dirección fantasma', () => {
		const tres: FieldKey[] = [
			'name',
			'addressStreet',
			'addressCity',
			'addressStreet',
			'addressCity',
			'addressStreet',
			'addressCity',
		];
		const [estado] = rowsToFormStates(
			[['Ana', 'A St', 'A City', '', '', 'C St', 'C City']],
			tres
		);

		expect(estado?.addresses.map((a) => a.street)).toEqual(['A St', 'C St']);
	});
});

describe('CsvImportDialog: tope de filas', () => {
	let mounted: VueWrapper | null = null;

	afterEach(() => {
		mounted?.unmount();
		mounted = null;
		olvidarTodo();
		document.body.innerHTML = '';
	});

	const libreta = {
		accountId: 'a1',
		accountName: 'ana@nube.ejemplo.com',
		id: 'b1',
		name: 'Personal',
		key: 'store:a1:/libreta',
	};

	/** Un CSV de una sola columna con `n` filas de datos. */
	const csvConFilas = (n: number) => `Name\n${'A\n'.repeat(n)}`;

	async function elegir(texto: string) {
		answerCommand('plugin:dialog|open', () => '/home/a/contactos.csv');
		answerCommand('read_csv', () => texto);
		mounted = mount(CsvImportDialog, {
			props: { open: true, addressBooks: [libreta] },
			attachTo: document.body.appendChild(document.createElement('div')),
		});
		await flushPromises();
		(document.querySelector('[data-testid="csv-choose"]') as HTMLElement).click();
		await flushPromises();
	}

	test('el tope se exporta y vale 10 000', () => {
		expect(MAX_IMPORT_ROWS).toBe(10_000);
	});

	test('un CSV con una fila de más se rechaza y no pasa a la vista previa', async () => {
		await elegir(csvConFilas(MAX_IMPORT_ROWS + 1));

		expect(document.querySelector('[role="alert"]')?.textContent).toContain('importar.demasiados');
		expect(document.querySelector('[data-testid="csv-choose"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="csv-confirm"]')).toBeNull();
	});

	test('un CSV con justo el tope de filas sí entra a la vista previa', async () => {
		await elegir(csvConFilas(MAX_IMPORT_ROWS));

		expect(document.querySelector('[role="alert"]')).toBeNull();
		expect(document.querySelector('[data-testid="csv-choose"]')).toBeNull();
		expect(document.querySelector('[data-testid="csv-confirm"]')).not.toBeNull();
	});
});

describe('el botón «Importar CSV»', () => {
	let mounted: VueWrapper | null = null;

	afterEach(() => {
		mounted?.unmount();
		mounted = null;
		olvidarTodo();
		document.body.innerHTML = '';
	});

	async function montar(lectura: () => unknown) {
		answerCommand('listar_cuentas', () => [
			{ id: 'a1', nombre: 'ana@nube.ejemplo.com', necesita_reconectarse: false },
		]);
		answerCommand('contactos_de_la_cuenta', lectura);
		mounted = mount(AddressBookView, {
			attachTo: document.body.appendChild(document.createElement('div')),
		});
		await flushPromises();
	}

	const boton = () =>
		mounted
			?.findAllComponents(ActionButton)
			.find((b) => b.attributes('data-testid') === 'import-csv');

	const conLibreta = () => ({
		libretas: [{ url: 'store:a1:/libreta', nombre: 'Personal' }],
		contactos: [],
		fallos: [],
	});

	test('aparece cuando hay una libreta donde poner lo importado', async () => {
		await montar(conLibreta);

		expect(boton()).toBeDefined();
	});

	test('al clickearlo se abre el diálogo de importar CSV', async () => {
		await montar(conLibreta);
		expect(document.querySelector('[data-testid="csv-choose"]')).toBeNull();

		await boton()?.trigger('click');
		await flushPromises();

		expect(document.querySelector('[data-testid="csv-choose"]')).not.toBeNull();
	});

	test('sin libretas no aparece', async () => {
		await montar(() => ({ libretas: [], contactos: [], fallos: [] }));

		expect(boton()).toBeUndefined();
	});

	test('con el almacén negado no aparece', async () => {
		await montar(() => {
			throw 'store-permission-denied';
		});

		expect(boton()).toBeUndefined();
	});
});
