//! Punto de entrada de una aplicación de VasakOS.
//!
//! Lo que hay acá no es decoración: cada pieza resuelve algo que en las
//! aplicaciones reales del escritorio se rompió al menos una vez.

mod accounts;
mod apertura;
mod carddav;
mod commands;
mod dav;
mod import;
mod instancia_unica;
mod locales;
mod photos;
mod qr;
mod scan;
mod store;
#[cfg(test)]
mod test_bus;
mod vcard;
mod ventana;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Las rutas que llegan de una segunda instancia antes de que el frontend
        // pueda escucharlas. Ver `instancia_unica::RutasPendientes`.
        .manage(instancia_unica::RutasPendientes::default())
        // El idioma de la sesión. **Con la ruta explícita de los catálogos**:
        // el plugin sólo prueba rutas relativas al ejecutable y al directorio
        // de trabajo, y ninguna existe cuando el binario está en /usr/bin. Sin
        // esto, un paquete instalado muestra las claves crudas
        // («views.home.title») en lugar de los textos. Ver `locales.rs`.
        .plugin(tauri_plugin_i18n_vsk::init_with_path(
            Some(locales::idioma_del_sistema()),
            locales::directorio(),
        ))
        // El clic derecho abre el menú de VasakOS y no el del motor del
        // navegador, que ofrece «Recargar» e «Inspeccionar elemento».
        // El diario del sistema, con el nombre de esta aplicación. Va **primero**
        // de todos los plugins: instala el gancho de pánico, y un pánico mientras
        // arranca otro plugin es de los más probables y de los que menos rastro
        // dejan — sin esto, sólo queda un volcado de núcleo sin símbolos.
        .plugin(tauri_plugin_vsk_journal::init())
        // **Una sola ventana de contactos, siempre.** Abrir la aplicación
        // estando ya abierta levanta la que hay en vez de dejar otra al lado:
        // sin esto, cada «Abrir» del aviso de contactos nuevos que muestra
        // `vasak-accounts-sync` apilaría un segundo backend entero —otro WebKit
        // con otra copia de la misma libreta— en el escritorio.
        //
        // Va **después** del diario y no primero, que es lo que recomienda el
        // plugin: lo único que hace una segunda instancia antes de morirse es
        // instalar el gancho de pánico, y a cambio se conserva la garantía de
        // que un pánico durante el arranque deja rastro.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            // Primero al frente: aunque no venga ningún `.vcf`, alguien pidió
            // abrir la agenda y tiene que verla. Después, rutear el argumento a
            // la ventana viva (abrir la vista previa de importación), si lo hubo.
            instancia_unica::traer_al_frente(app);
            instancia_unica::atender(app, &argv, std::path::Path::new(&cwd));
        }))
        .plugin(tauri_plugin_vsk_contextual_menu::init())
        .plugin(tauri_plugin_config_manager::init())
        .plugin(tauri_plugin_vicons::init())
        .plugin(tauri_plugin_shell::init())
        // El diálogo del sistema para elegir dónde guardar lo exportado.
        .plugin(tauri_plugin_dialog::init())
        // El almacén del sistema: comprueba al sincronizador, atiende
        // «Actualizar» y el estado, y avisa de lo nuevo de los contactos.
        .plugin(tauri_plugin_vsk_store::init(&["contacts"]))
        .invoke_handler(tauri::generate_handler![
            commands::listar_cuentas,
            commands::contactos_de_la_cuenta,
            commands::request_store_permission_again,
            commands::request_mail_history_permission_again,
            commands::mail_history,
            commands::save_contact,
            commands::delete_contact,
            commands::list_contact_conflicts,
            commands::get_contact_conflict,
            commands::resolve_contact_conflict,
            photos::contact_photo,
            qr::generate_vcard_qr,
            scan::scan_vcard_qr,
            commands::own_card_address,
            commands::buscar_en_servidor,
            commands::exportar_csv,
            commands::exportar_vcf,
            import::import_vcf,
            import::read_csv,
            instancia_unica::rutas_de_apertura,
            commands::webkit::tune_webview,
        ])
        .setup(|app| {
            // Lo nuevo que trae el sincronizador, para que la agenda se relea sola.
            // La ventana nace oculta y la muestra el frontend cuando ya tiene los
            // textos y el tema. Esto la muestra igual si el frontend nunca llega:
            // ver `ventana.rs`.
            ventana::mostrar_aunque_el_frontend_falle(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error al ejecutar la aplicación");
}
