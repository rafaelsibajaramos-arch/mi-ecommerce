# Operación de recargas de StreamingMayor

## Nequi directo

El acceso de clientes está en `/account/wallet/nequi`. El antiguo acceso `/recargas-automaticas` redirige temporalmente a esa pantalla. El destino se lee de la configuración del servidor con una sesión activa de cliente. El número no se publica en el código.

1. Abre `/admin/nequi` con una cuenta de administrador. En **Configuración**, verifica el destino y la antigüedad admitida para avisos previos a la solicitud. El tiempo de búsqueda desde que el cliente registra el envío siempre es de cinco minutos. Dejar el número vacío pausa las solicitudes nuevas.
2. Ponle un nombre al equipo, pulsa **Crear código** y pega el código de un solo uso en **Configurar servidor** de Recargas Monitor. Caduca a los 10 minutos. Usa `https://www.streamingmayor1.com`. No compartas el código.
3. En el teléfono receptor pulsa **Vincular**, autoriza el acceso a notificaciones, activa el monitoreo y pulsa **Probar conexión**. Actualiza el panel. El destino aparece al confirmarse el estado de un teléfono vinculado. Tras 24 horas sin informe de estado se oculta. El equipo comunica el estado de su cola. El acceso de Android y la captura deben comprobarse en el propio teléfono.
4. El cliente registra el importe exacto en COP y los datos del titular que envía el dinero. El pago y la solicitud pueden llegar en cualquier orden. Deben coincidir dos palabras completas distintas del aviso, una en el campo de nombres y otra en el de apellidos. Se ignoran tildes, mayúsculas y conectores. Con un solo par válido, el servidor registra el abono y actualiza el saldo en la misma transacción. Las bonificaciones de Bre-B siguen pausadas.
5. Si no se encuentra un match a tiempo, la solicitud pasa a **Vencida**. El cliente puede revisar los datos con **Nueva solicitud** y registrarla otra vez. No debe repetir la transferencia. Si el aviso ya excede la antigüedad admitida o el lector no lo capturó, debe contactar con soporte.
6. El [abono automático](supabase/migrations/20261215024033_nequi_match_automatico.sql) se activa solo para solicitudes y avisos nuevos. La firma acredita el origen en el teléfono vinculado. El aviso carece de referencia bancaria única y la coincidencia de palabras no demuestra que quien hizo la solicitud sea el titular. Existe riesgo de coincidencias erróneas. [Comprueba el movimiento en Nequi](https://ayuda.nequi.com.co/hc/es/articles/34035891603341--C%C3%B3mo-saber-si-un-pago-hecho-desde-Nequi-es-real) ante dudas o reclamaciones.

### Panel de administración

- **Recargas de hoy** reúne las solicitudes por fecha de creación. **Banco de hoy** reúne los avisos por fecha de recepción en el servidor. Ambas vistas usan la hora de Bogotá, incluyen las anulaciones y permiten buscar otros días. El importe acreditado excluye las reversiones.
- **Con match** muestra los avisos vinculados. **Disponibles** reúne los avisos sin asignar e identifica los anteriores al corte o al margen aplicable. **Buscando** muestra solicitudes vigentes sin enlace. La base de datos controla el plazo aunque el cliente cierre la página.
- **Por revisar** incluye coincidencias ambiguas y posibles duplicados. Comprueba el titular, la referencia, el valor y la fecha en el banco. Revisa también si ya se abonó por otro canal. Usa **Revisar** para resolver estos casos, confirma los campos del titular y elige la solicitud vigente. Verifica la referencia bancaria y usa **Acreditar**. El identificador de Android solo identifica el aviso.
- En **Disponibles** o **Banco de hoy**, pulsa **Anular** sobre un pago disponible para retirarlo de la búsqueda al instante. El historial del banco lo conserva como anulado y el sistema registra un motivo automático. Las demás anulaciones piden confirmación y motivo. Si la solicitud sigue sin abono, el saldo permanece igual. Para una recarga acreditada, se registra un débito único contra el abono original y se invalida el aviso. Si falta saldo se impide la operación. El historial se conserva. Un reembolso en Nequi es una operación aparte.
- Para frenar los abonos automáticos conservando datos y revisión, un administrador de la base puede usar la [pausa específica](supabase/rollback/20261215024033_nequi_match_automatico.sql). Para reactivarlos tras conciliar lo pendiente, establece un nuevo corte con `update public.nequi_config set automatico_desde=clock_timestamp() where id`. El corte evita procesar el histórico.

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
