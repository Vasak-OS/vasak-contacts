/**
 * Cada paquete `@tauri-apps/*` tiene que estar en la misma minor que su crate.
 *
 * El CLI de Tauri corta `tauri build` si la versión npm y la del crate de Rust
 * no coinciden en major.minor. Se compara lo que *realmente se resuelve*
 * (`bun.lock` y `src-tauri/Cargo.lock`), no el rango de `package.json`: un
 * `^2.9.0` baja 2.9.0 aunque el crate tope sea 2.8.4.
 *
 * Mapeo: `api` -> `tauri`, `cli` -> `tauri-cli`, `plugin-x` -> `tauri-plugin-x`.
 * Un paquete sin crate (el `cli` no figura en Cargo.lock) se ignora; un plugin
 * sin crate es un error.
 */

import { describe, expect, test } from 'bun:test';

const root = new URL('../', import.meta.url);

export function crateFor(npmName: string): string {
	const short = npmName.replace('@tauri-apps/', '');
	if (short === 'api') return 'tauri';
	if (short === 'cli') return 'tauri-cli';
	return `tauri-${short}`;
}

export function minor(version: string): string {
	const [major, mnr] = version.split('.');
	return `${major}.${mnr}`;
}

/** Escapa los metacaracteres de regex de un literal, la barra invertida incluida. */
export function escapeRegExp(literal: string): string {
	return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Versión resuelta de un paquete npm en `bun.lock`. */
export function resolvedNpmVersion(lock: string, name: string): string | undefined {
	const escaped = escapeRegExp(name);
	return lock.match(new RegExp(`"${escaped}": \\["${escaped}@([^"]+)"`))?.[1];
}

/** Versión de un crate en `Cargo.lock`. */
export function resolvedCrateVersion(lock: string, name: string): string | undefined {
	const escaped = escapeRegExp(name);
	return lock.match(new RegExp(`\\[\\[package\\]\\]\\nname = "${escaped}"\\nversion = "([^"]+)"`))?.[1];
}

/** Devuelve una línea por cada paquete cuya minor no case con la de su crate. */
export function findMismatches(pkg: any, bunLock: string, cargoLock: string): string[] {
	const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => n.startsWith('@tauri-apps/'));
	const problems: string[] = [];
	for (const name of deps) {
		const crate = crateFor(name);
		const npmVersion = resolvedNpmVersion(bunLock, name);
		const crateVersion = resolvedCrateVersion(cargoLock, crate);
		if (!npmVersion) {
			problems.push(`${name}: no se resuelve en bun.lock`);
		} else if (!crateVersion) {
			if (name.includes('/plugin-')) problems.push(`${name}@${npmVersion}: no hay crate ${crate} en Cargo.lock`);
		} else if (minor(npmVersion) !== minor(crateVersion)) {
			problems.push(`${name}@${npmVersion} no case con el crate ${crate}@${crateVersion}`);
		}
	}
	return problems;
}

describe('versiones de @tauri-apps/* contra sus crates', () => {
	test('cada paquete npm de Tauri está en la misma minor que su crate', async () => {
		const pkg = await Bun.file(new URL('package.json', root)).json();
		const bunLock = await Bun.file(new URL('bun.lock', root)).text();
		const cargoLock = await Bun.file(new URL('src-tauri/Cargo.lock', root)).text();

		expect(findMismatches(pkg, bunLock, cargoLock)).toEqual([]);
	});

	test('la guarda detecta una minor desalineada y nombra paquete y versiones', () => {
		const pkg = { dependencies: { '@tauri-apps/plugin-dialog': '^2.9.0' } };
		const bunLock = '"@tauri-apps/plugin-dialog": ["@tauri-apps/plugin-dialog@2.9.0", "", {}, "x"],';
		const cargoLock = '[[package]]\nname = "tauri-plugin-dialog"\nversion = "2.8.4"\n';

		expect(findMismatches(pkg, bunLock, cargoLock)).toEqual([
			'@tauri-apps/plugin-dialog@2.9.0 no case con el crate tauri-plugin-dialog@2.8.4',
		]);
	});

	test('la guarda cubre al menos api, dialog y shell', async () => {
		const pkg = await Bun.file(new URL('package.json', root)).json();
		const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
		for (const n of ['@tauri-apps/api', '@tauri-apps/plugin-dialog', '@tauri-apps/plugin-shell']) {
			expect(names).toContain(n);
		}
	});
});
