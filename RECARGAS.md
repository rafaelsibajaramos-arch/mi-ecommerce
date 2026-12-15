# Operación de recargas de StreamingMayor

## Nequi directo

El acceso de clientes está en `/account/wallet/nequi`. El antiguo acceso `/recargas-automaticas` redirige temporalmente a esa pantalla. El destino se lee de la configuración del servidor con una sesión activa de cliente. El número no se publica en el código.

1. Abre `/admin/nequi` con una cuenta de administrador. Verifica el número del celular receptor y el plazo de coincidencia. El valor inicial es de 120 minutos a cada lado de la detección del aviso. Dejar el número vacío pausa las solicitudes nuevas.
2. Ponle un nombre al equipo, pulsa **Crear código** y pega el código de un solo uso en **Configurar servidor** de Recargas Monitor. Caduca a los 10 minutos. Usa `https://www.streamingmayor1.com`. No compartas el código.
3. En el teléfono receptor pulsa **Vincular**, autoriza el acceso a notificaciones, activa el monitoreo y pulsa **Probar conexión**. Actualiza el panel. El destino aparece al confirmarse el estado de un teléfono vinculado. Tras 24 horas sin informe de estado se oculta. El equipo comunica el estado de su cola. El acceso de Android y la captura deben comprobarse en el propio teléfono.
4. El cliente registra el importe exacto y los nombres y apellidos del titular que envía el dinero. Solicitud y aviso pueden llegar en cualquier orden. La solicitud queda disponible aunque no llegue el aviso. Si se pierde una notificación, revisa el movimiento directamente en el banco. El teléfono solo reintenta avisos ya capturados.
5. En **Revisar**, confirma los nombres y apellidos a partir de información fiable y pulsa **Comprobar coincidencias**. Se exigen un nombre y un apellido en sus campos respectivos, el mismo valor en pesos y una diferencia de tiempo dentro del plazo. Dos solicitudes compatibles, nombres ambiguos o movimientos parecidos requieren intervención humana.
6. Comprueba la entrada en los movimientos de tu propia cuenta. Revisa titular, fecha, valor, referencia real y que nadie lo haya acreditado por otro canal. Sigue las [indicaciones de Nequi para validar pagos](https://ayuda.nequi.com.co/hc/es/articles/34035891603341--C%C3%B3mo-saber-si-un-pago-hecho-desde-Nequi-es-real). Si hay dudas, deja el caso abierto. El UUID de Android identifica el aviso. La referencia de verificación la proporciona el banco.
7. Elige la solicitud correcta y registra la verificación bancaria. El saldo sigue igual hasta confirmar **Acreditar**. La referencia bancaria normalizada se conserva como resumen SHA-256 único. El movimiento contable y el saldo se actualizan en una transacción. Las bonificaciones de Bre-B permanecen pausadas.

## Pausa y recuperación

- Las solicitudes Bre-B previas quedan en `/admin/recargas-automaticas` para consulta. No se migran, rechazan ni acreditan automáticamente. Consulta la referencia y la billetera antes de atender reclamaciones. No pidas que repitan el pago.
- `lib/recargas.ts` controla los enlaces y la pausa en las rutas web, incluido el cron de correo. Los lectores Python de esta versión solo trabajan con `STREAMINGMAYOR_BREB=activo`. El cron de tasa de cambio y las operaciones ordinarias de la billetera permanecen intactos.
- La [pausa en Supabase](supabase/migrations/20261215000128_pausar_breb.sql) impide escrituras de Bre-B incluso desde versiones anteriores del lector. El programador externo puede seguir invocando la URL del cron, que devuelve el estado en pausa sin consultar Gmail. Si existe una copia externa independiente de los scripts, mantenla detenida.
- Para reactivar Bre-B con autorización, revisa los pendientes y los correos acumulados antes de volver a permitir el procesamiento. Revisa que ningún movimiento ya se haya abonado por otro medio. Retira la pausa mediante una nueva migración con el contenido de la [reversión específica](supabase/rollback/20261215000128_pausar_breb.sql). Ajusta `brebActivo` y publica la web. Solo en instalaciones con lector Python habilita su variable y reinicia el lector. Evita dos lectores simultáneos.
- La [migración Nequi](supabase/migrations/20261215000015_nequi_directo.sql) es independiente. Si necesitas retirar el canal, pausa los envíos y concilia los casos abiertos antes de [archivarlo](supabase/rollback/20261215000015_nequi_directo.sql). Conserva el archivo y los movimientos. No vuelvas a procesar referencias archivadas.
- La APK y las claves de firma son privadas. No subas el código temporal de vinculación, variables de servidor, respaldos de firma ni notificaciones bancarias a Git.

## Validación

Ejecuta las pruebas de protocolo y catálogo con Node 22.16 o compatible. Para el contrato de rutas compila primero la web con configuración ficticia local. La prueba SQL utiliza `pg` y un clúster PostgreSQL desechable en `127.0.0.1:56915` con usuario `postgres` capaz de crear bases y roles. Crea una base temporal separada, ejecuta migraciones y reversiones sobre datos ficticios y elimina solo la base de prueba. Nunca conectes ese puerto con producción.

```sh
node --experimental-strip-types --test tests/catalog.test.mjs tests/nequi-protocol.test.mjs
node --experimental-strip-types tests/nequi-database.mjs --routes
```
