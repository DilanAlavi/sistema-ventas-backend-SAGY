# SAGY · Backend (API)

API del **Sistema de Ventas e Inventarios**.

- **NestJS 11** + **TypeScript**
- **Prisma 6** como ORM (schema, migraciones, consultas y seed)
- **PostgreSQL en Supabase** (no hay base de datos local)
- Despliegue en **Render**

## Requisitos

- Node.js 20 o superior
- Acceso al proyecto de Supabase (pide las URLs de conexión al líder del equipo)

## Configuración local

```bash
npm install                 # instala dependencias y genera Prisma Client
cp .env.example .env        # luego completa DATABASE_URL, DIRECT_URL y JWT_SECRET
npm run start:dev           # http://localhost:3000/api
```

> El archivo `.env` **nunca** se sube a GitHub.

## Scripts

| Comando | Qué hace |
|---|---|
| `npm run start:dev` | Levanta la API en modo desarrollo (se recarga sola) |
| `npm run build` | Genera Prisma Client y compila a `dist/` |
| `npm start` | Ejecuta la versión compilada (producción) |
| `npm run lint` / `npm run format` | ESLint y Prettier |
| `npm run prisma:migrate` | Crea y aplica una migración nueva (desarrollo) |
| `npm run prisma:deploy` | Aplica migraciones pendientes (producción) |
| `npm run prisma:seed` | Carga sedes y usuarios de prueba (se puede repetir) |
| `npm run prisma:studio` | Abre una interfaz visual para ver los datos |

## Estructura

```
prisma/
  schema.prisma        Tablas: company, locations, users, user_sessions, audit_logs
  migrations/          Historial de cambios de la base
  seed.ts              Datos iniciales
src/
  auth/                Login, logout, guard de sesión (JWT + inactividad)
  users/               Gestión de usuarios
  locations/           Sedes (centrales, sucursales, almacenes)
  audit/               Auditoría: sesiones (entrada/salida) y acciones
  company/             Información de la empresa
  dashboard/           Panel de inicio (un solo endpoint)
  common/              Decoradores, guards, filtros y utilidades compartidas
```

## Roles y permisos

| Rol | Usuarios | Sedes | Auditoría | Empresa |
|---|---|---|---|---|
| `ADMIN` | Todos; crea cualquier rol en cualquier sede | Ver / crear / editar | Todo | Editar |
| `BRANCH_ADMIN` | Solo su sede; crea Vendedor e Inventario | Ver la suya | Solo su sede | — |
| `SELLER` / `INVENTORY` | Solo su perfil | — | — | — |

Los permisos se validan **en el backend** (`@Roles()` + reglas en cada servicio), no solo en la interfaz.

## Sesiones y auditoría

- **Login** solo con usuario y contraseña (no hay registro público).
- 5 intentos fallidos → cuenta bloqueada 15 minutos.
- La sesión se cierra tras **4 horas sin actividad** o **12 horas** en total.
- `user_sessions` guarda hora de entrada, última actividad, hora de salida y motivo
  (`MANUAL`, `INACTIVITY`, `EXPIRED`, `FORCED`).
- `audit_logs` guarda cada acción con sus datos antes/después, IP y navegador.
  **Es inmutable**: un trigger en la base impide modificar o borrar registros.
- Todas las tablas tienen RLS activado, así la Data API pública de Supabase no puede leerlas.

## Usuarios de prueba (seed)

Contraseña de todos: `12345678`

| Usuario | Rol | Sede |
|---|---|---|
| `admin1` | Administrador | Central Cancha |
| `adminsucursal1` | Admin Sucursal | Sucursal Cancha |
| `vendedor1` | Vendedor | Sucursal Cancha |
| `inventario1` | Inventario | Almacén Cancha 1 |

Sedes: Central Cancha, Central Barrientos, Sucursal Cancha, Almacén Cancha 1, Almacén Cancha 2 y Almacén Barrientos 1.

## Despliegue en Render

1. **New → Web Service** y conecta este repositorio.
2. Configuración:
   - **Region:** Virginia (US East), la más cercana a la base de datos en Canadá
   - **Build Command:** `npm ci --include=dev && npm run build && npm run prisma:deploy`
     (`--include=dev` es necesario porque Nest CLI y Prisma CLI son dependencias de desarrollo)
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
3. Variables de entorno: las mismas de `.env.example`, con:
   - `NODE_ENV=production`
   - `FRONTEND_URL=https://<tu-app>.vercel.app`
   - un `JWT_SECRET` nuevo y largo

## Endpoints principales

Todos bajo el prefijo `/api`.

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/auth/login` | Iniciar sesión |
| POST | `/auth/logout` | Cerrar sesión |
| GET | `/auth/me` | Usuario actual |
| GET / POST | `/users` | Listar (búsqueda, filtros, paginación) / crear |
| GET / PATCH | `/users/:id` | Ver / editar (enviar `password` la resetea) |
| PATCH | `/users/:id/status` | Activar / desactivar |
| GET | `/users/:id/activity` | Últimas sesiones y acciones |
| GET / POST / PATCH | `/locations` | Sedes |
| GET | `/locations/options` | Sedes para formularios |
| GET | `/audit/sessions` | Entradas y salidas |
| GET | `/audit/logs` | Historial de acciones |
| GET / PUT | `/company` | Información de la empresa |
| GET | `/dashboard` | Panel de inicio según el rol (`?locationId=` solo para el Admin) |
| GET | `/health` | Estado del servicio |

## Módulo de Productos

- **Productos:** código (de la empresa, único), nombre, nombres alternativos, marca, categoría,
  unidad base (PIEZA/UNIDAD) y empaque. Todo se guarda en **MAYÚSCULAS**.
- **Código de barras:** EAN-13 interno generado por el sistema (`20` + secuencia + dígito verificador),
  con una secuencia de PostgreSQL (`product_barcode_seq`) para que nunca se repita.
- **Empaque (3 niveles):** CAJA → PAQUETE → PIEZA/UNIDAD. Reglas en `src/products/packaging.ts`:
  - Caja con paquetes: `unitsPerPackage` × `packagesPerBox` = `unitsPerBox` (se calcula solo)
  - Solo paquete: `unitsPerPackage`
  - Caja sin paquetes: `unitsPerBox`
- **Categorías y marcas:** nombres únicos en MAYÚSCULAS; se comparan sin acentos
  ("plomeria" = "PLOMERÍA"). Las marcas nuevas se crean solas al guardar o importar.
- **Excel:** plantilla con listas desplegables, importación masiva (las filas con error no se
  suben y se informan una por una) y exportación con los filtros de la tabla.
- Los productos, categorías y marcas se **desactivan**, no se borran.

| Acción | Admin | Inventario | Admin Sucursal / Vendedor |
|---|---|---|---|
| Ver productos y empaques, exportar | ✅ | ✅ | ✅ |
| Crear / editar / desactivar / importar | ✅ | ✅ | — |
| Categorías y marcas | ✅ | ✅ | — |

| Método | Ruta | Descripción |
|---|---|---|
| GET / POST | `/products` | Listar (búsqueda, filtros, paginación) / crear |
| GET / PATCH | `/products/:id` | Ver / editar |
| PATCH | `/products/:id/status` | Activar / desactivar |
| GET | `/products/packaging-summary` | Conteo por tipo de empaque |
| GET | `/products/import/template` | Descargar plantilla Excel |
| POST | `/products/import` | Importar Excel (campo `file`) |
| GET | `/products/export` | Exportar a Excel |
| GET / POST / PATCH | `/categories`, `/brands` | Categorías y marcas |

## Módulo de Inventario

- **Stock por producto y por sede** (`stock_levels`), guardado en la unidad base (piezas/unidades).
  Cajas cerradas, paquetes y sueltas se **calculan** con el empaque del producto
  (`src/inventory/stock-math.ts`). Ej: CODO (caja 850, paquete 50), 1055 pzas →
  1 caja cerrada · 21 paquetes (4 fuera de caja) · 5 sueltas.
- **Movimientos (kardex)** en `stock_movements`: carga inicial, ingreso y ajuste (sumar, restar o
  conteo físico, con motivo obligatorio). Cada uno guarda cantidad, saldo, usuario y fecha.
  **Es inmutable** (trigger en la base) y el stock **nunca puede quedar negativo** (CHECK).
- **Stock mínimo por sede**, definido en piezas/unidades, paquetes o cajas. Si el stock baja de ahí,
  aparece en **Bajo stock** y en la campanita. Si cambia el empaque, los mínimos se recalculan.

| Acción | Admin | Admin Sucursal | Vendedor / Inventario |
|---|---|---|---|
| Ver existencias, bajo stock, movimientos, campanita | Todas las sedes | Su sede | Su sede |
| Ingresos, ajustes y mínimos | Todas las sedes (incluye almacenes) | Su sede | — |

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/inventory/stock` | Existencias por producto (búsqueda, sede, categoría, marca, con/sin/bajo stock) |
| GET | `/inventory/products/:id` | Stock del producto en cada sede + últimos movimientos |
| GET | `/inventory/low-stock` | Bajo stock (más urgente primero) |
| GET | `/inventory/alerts` | Campanita: total y los más urgentes |
| GET / POST | `/inventory/movements` | Kardex / registrar ingreso o ajuste |
| PUT | `/inventory/minimum` | Definir o quitar el stock mínimo |
| GET | `/inventory/export?view=stock\|low` | Excel de existencias o bajo stock |

El seed crea un stock inicial inventado para todas las sedes (staging).

### Añadir stock y envíos entre sedes

- **Añadir stock** (`POST /inventory/entries`): varios productos a la vez; cada línea en piezas/unidades,
  paquetes o cajas. Admin en cualquier sede, Admin Sucursal en la suya.
- **Envíos** (`/inventory/transfers`), numerados `ENV-000001`:
  1. La sede de origen crea el envío → el stock **sale del origen al enviar** (estado *En camino*).
  2. La sede de destino lo ve en *Por recibir* y en la campanita.
  3. Al **recibir** indica cuánto llegó de cada producto: se suma lo recibido y la diferencia queda
     registrada como **faltante**. Solo se puede confirmar **una vez** (quién y a qué hora queda guardado).
  4. **Rechazar** (destino, con motivo) o **cancelar** (origen) devuelve todo al stock del origen.
- Pueden enviar y recibir **todos los roles** en su propia sede; el Admin en cualquiera; el Admin
  Sucursal además puede **traer de un almacén hacia su sucursal**.
- Cada paso genera movimientos en el kardex (`TRANSFER_OUT`, `TRANSFER_IN`, `TRANSFER_RETURN`).

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/inventory/entries` | Añadir stock (varios productos) |
| GET | `/inventory/picker` | Buscar productos con su stock en una sede |
| GET / POST | `/inventory/transfers` | Listar (por recibir / enviados / historial) / crear envío |
| GET | `/inventory/transfers/:id` | Detalle con ítems enviados y recibidos |
| POST | `/inventory/transfers/:id/receive` | Confirmar recepción (con faltantes) |
| POST | `/inventory/transfers/:id/reject` | Rechazar (vuelve al origen) |
| POST | `/inventory/transfers/:id/cancel` | Cancelar (vuelve al origen) |

## Módulo de Precios

Solo el **Admin** edita. Los demás ven los precios de la **zona de su sede**, sin costos.

- **Zonas de precio** (`price_zones`): CANCHA (mercado competitivo) y BARRIENTOS (mercado normal).
  Cada sede que vende pertenece a una zona; una sede nueva se suma a una zona existente.
- **Tipos de cliente** (`price_lists`): MENOR 1, MENOR 2, MAYOR 1, MAYOR 2… configurables. Cada uno puede
  tener un **respaldo**: si no tiene precio propio usa el de otra lista (ej: CARPINTERO → MAYOR 1).
- **Presentaciones** por producto (`product_presentations`): PIEZA, PAR, JUEGO DE N, MEDIA DOCENA,
  DOCENA, PAQUETE, CAJA u otra. PAQUETE y CAJA toman sus unidades del empaque. Cada una puede tener **costo**.
- **Precios** (`prices`): por presentación × zona × tipo de cliente.
  - *Fijo*: monto escrito.
  - *Calculado (AUTO)*: proporcional desde otra presentación y **redondeado hacia arriba al Bs entero**
    (docena 55 → pieza 4.58 → 5; media docena 27.50 → 28).
  - La **caja cerrada** es su propia presentación: el precio especial solo aplica por cajas completas.
- **Reglas de venta** del producto: se vende de N en N (ej: solo en pares) y "al mayor solo paquetes/cajas
  cerrados". Se aplicarán en el módulo de Ventas.
- **Historial** inmutable de cada cambio de precio o costo (`price_history`).
- **Excel**: exportar (sirve como plantilla) e importar (número = precio, AUTO = calculado, `-` = quitar,
  vacío = sin cambio).

Lógica de cálculo: `src/prices/pricing.ts` (la misma en el frontend: `src/lib/pricing.ts`).

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/prices/config` | Zonas, tipos de cliente y sedes que venden |
| POST / PATCH | `/prices/lists`, `/prices/zones` | Configuración (Admin) |
| GET | `/prices` | Lista de precios vigentes por zona |
| GET / PUT | `/prices/products/:id` | Editor de precios de un producto (PUT: Admin) |
| GET / POST | `/prices/export`, `/prices/import` | Excel de precios (Admin) |

## Módulo de Ventas

- **Clientes** (`/customers`): nombre, CI/NIT, celular y **tipo de cliente** (lista de precios).
  Todos pueden crearlos y editar sus datos, pero solo Admin y Admin Sucursal asignan tipos mayoristas (o con
  respaldo mayorista) o cambian el tipo de un cliente. Solo el Admin los desactiva.
- **Nueva venta** (`POST /sales`): sin cliente → **CLIENTE GENERAL** con el primer tipo minorista (MENOR 1).
  El backend **recalcula todos los precios** (zona de la sede + tipo de cliente + presentación) y valida:
  sin precio = no se vende; "al mayor solo cerrados"; venta de N en N; el monto recibido alcanza el total.
  Pago en **efectivo** con cálculo de **cambio**. El vendedor no puede cambiar precios ni hacer descuentos.
- **Nota de venta en PDF** (`GET /sales/:id/pdf`), tamaño carta; si se anula, sale marcada "ANULADA".
- **Ventas del día** (`GET /sales?date=YYYY-MM-DD`): vendido, devuelto, neto, anuladas y neto por vendedor.
  El **Vendedor** solo ve sus propias ventas de hoy (también en el detalle y el PDF).
- **Anular** (`POST /sales/:id/cancel`, con motivo): Admin o Admin Sucursal de la sede.
- **Devolución parcial** (`POST /sales/:id/returns`, con motivo): Admin o Admin Sucursal de la sede.
  - La venta original no cambia; se crea `sale_returns` + `sale_return_items` (inmutables), numerados `DEV-000001`.
  - Se devuelve por línea de la venta: misma presentación y **precio al que se vendió**, hasta lo que falte devolver.
  - El efectivo sale de la caja del turno de la venta si sigue abierta; si ya cerró, de la caja abierta de quien devuelve.
  - Si `deductStockOnSale` está activo (o esa venta había descontado stock), entra stock con un movimiento `RETURN`.
  - En los reportes resta el **día en que se devuelve**, no el día de la venta.
  - Una venta con devoluciones ya no se anula: se devuelve lo que falta.
  - Comprobante: `GET /sales/:id/returns/:returnId/pdf`.
- **Stock**: la configuración `deductStockOnSale` (apagada por defecto) decide si cada venta descuenta stock.
  Se enciende desde Ventas del día (solo Admin) cuando el inventario real esté confirmado.
- Los ítems de una venta son inmutables (trigger); la venta se anula, no se edita.

Venden: Admin (cualquier sede con zona de precios), Admin Sucursal y Vendedor (su sede).

## Ventas a crédito y cobranza

- **Crédito del cliente** (`PUT /customers/:id/credit`, solo Admin): `creditEnabled`, `creditLimit` (Bs) y `creditDays`.
- **Vender a crédito**: `POST /sales` con `credit` (todo o una parte; el resto en efectivo en `paid`). La venta guarda
  `creditAmount`, `cashAmount` (columna calculada por la base de datos) y `dueDate`.
  - No a CLIENTE GENERAL ni a clientes sin crédito habilitado.
  - Se bloquea (`409 CREDIT_BLOCKED`) si supera el límite o si hay deudas vencidas. El Admin puede hacerla con `creditNote`.
- **Saldo de una venta** = crédito − abonos aplicados − devoluciones que bajaron la deuda. Siempre se calcula, no se guarda.
- **Abonos** (`POST /receivables/:customerId/payments`): en efectivo, entran en la caja abierta de quien cobra. Se aplican a
  la deuda más antigua, o a `saleId`. No pueden superar lo que debe. Son inmutables y se numeran `REC-000001`.
- **Devolución** de una venta a crédito: baja primero la deuda de esa venta; solo el resto se entrega en efectivo.
- **Anular** una venta a crédito anula su deuda; si ya tenía abonos, ese efectivo sale de la caja.
- **Cuentas por cobrar**: `GET /receivables` (sede, búsqueda, vencidos), `GET /receivables/:customerId` (estado de cuenta),
  `GET /receivables/:customerId/pdf` y `GET /receivables/:customerId/payments/:id/pdf`. Admin, Admin Sucursal y Vendedor.

## Historial de compras por cliente

`GET /customers/:id/purchases` (lista paginada y resumen), `/customers/:id/products` (lo que más lleva, por sucursal) y
`/customers/:id/purchases/export` (Excel). Filtros: `from`, `to`, `locationId`; sin fechas, toda la historia.

- Solo Admin (todas las sedes) y Admin Sucursal (siempre la suya). El Vendedor ve del cliente solo su cuenta.
- Las anuladas se listan, pero no suman. **Lo devuelto se resta de su compra**, aunque la devolución sea de otro día: así la lista
  suma igual que el resumen. (En Reportes y Ventas del día la devolución resta el día en que se hizo.)
- **Frecuencia** (`everyDays`): días entre la primera y la última visita, entre las visitas menos una. Varias compras en un día son
  una visita; con una sola visita es `null`.
- **Última compra de un producto**: en esa sucursal y en toda la historia, aunque haya un rango de fechas. Se marca "dejó de comprar"
  a partir de `stoppedDays` días (30 por defecto; la pantalla deja elegir).
- Las ventas a CLIENTE GENERAL no tienen cliente: no entran en ningún historial.

## Cotizaciones

`COT-000001`: precios ofrecidos a un cliente (registrado o con el nombre escrito). **No mueve caja ni stock** y no necesita
caja abierta. Admin, Admin Sucursal y Vendedor ven todas las de su sede (el Admin, todas).

- **Mismo precio que la venta**: `SalePricingService` (`src/sales/sale-pricing.service.ts`) es el único cálculo: tipo de
  cliente, Plus, precio por cantidad, venta de N en N y mayorista solo cerrado. Ventas y cotizaciones lo usan igual.
- **Estados**: VIGENTE, VENCIDA, CONVERTIDA y ANULADA. La vencida no se guarda: es una vigente cuya fecha pasó (7 días por
  defecto, de 1 a 90; vale hasta el final del último día, hora de Bolivia).
- **Convertir** (`POST /sales` con `quoteId`): `keepQuotedPrices` respeta lo cotizado solo si está vigente y es el mismo
  cliente. Si de un producto cambia la cantidad o la presentación, ese producto va al precio de hoy. Una cotización da una
  sola venta vigente (índice único); si esa venta se anula, se puede volver a convertir.
- `GET /quotes` (estado, fechas, vendedor, sede, búsqueda), `POST /quotes`, `GET /quotes/:id`, `/:id/cart` (para la caja),
  `/:id/pdf`, `/:id/text` (resumen para WhatsApp), `POST /quotes/:id/cancel` (quien la hizo o un administrador).

## Panel de inicio

`GET /dashboard` devuelve todo el panel en una llamada, con las consultas en paralelo. Código en `src/dashboard`.

| Rol | Qué recibe |
|---|---|
| Admin | Toda la empresa o la sucursal elegida, y lo que se debe a proveedores (siempre de toda la empresa) |
| Admin Sucursal | Lo mismo de su sede, pida lo que pida, sin proveedores |
| Vendedor | Solo lo suyo de hoy: ventas, productos, su caja y sus cotizaciones |
| Inventario | Envíos por recibir, sin montos |

- Los montos salen con las reglas de Reportes, Cobranza y Por pagar, para que cada número coincida con su pantalla.
- Ayer y la semana pasada se comparan **hasta la misma hora** (`soFar`); `net` es el día completo.
- Productos más vendidos: por monto neto. Conversión: de las cotizaciones hechas este mes, cuántas son venta.

## Reportes de ventas

Admin (todas las sedes) y Admin Sucursal (solo la suya, pida lo que pida). Código en `src/reports`.

- `GET /reports/sales?from=AAAA-MM-DD&to=AAAA-MM-DD&locationId=&sellerId=`: resumen, por día, por sucursal, por vendedor,
  por categoría, por marca y por tipo de cliente. Días de Bolivia, hasta un año por consulta.
- `GET /reports/sales/export?format=xlsx|pdf&section=all|summary|days|locations|sellers|products|types` (se audita: `REPORT_EXPORTED`).
- `GET /reports/filters`: sucursales y vendedores para los filtros.
- **Mismas reglas que Ventas del día**: neto = vendido − devuelto. Las anuladas no suman; la devolución resta el día en que se
  hace, a la sede y al vendedor de la venta original.
- Se agrupa en PostgreSQL (`GROUPING SETS`), en una sola transacción, para que todos los cuadros sumen lo mismo.
- **PLUS**: `sales.plus_customer` guarda si el cliente estaba en Precios Plus al comprar. Las ventas anteriores a esa columna
  aparecen en su tipo mayorista.
- Categoría y marca son las que el producto tiene hoy.

## Productos más vendidos

Admin (todas las sedes) y Admin Sucursal (solo la suya). `src/reports/product-reports.service.ts`.

- `GET /reports/products?from=&to=&locationId=&categoryId=&brandId=&type=&customerId=`: todos los productos con sus piezas, monto y
  número de ventas en cada sucursal, su stock y su última venta. Los que no se vendieron vienen en cero: son la lista «sin ventas»
  y permiten buscar cualquiera. La pantalla ordena, busca y pagina sin volver a consultar.
- `customerId=general` son las ventas a CLIENTE GENERAL. `type` es el tipo de cliente **al comprar**, o `PLUS`.
- `GET /reports/products/customers`: clientes que compraron en el periodo. `GET /reports/products/:id`: ficha (12 meses hasta `to`,
  sucursales, presentaciones y clientes).
- `GET /reports/products/export?format=xlsx|pdf&view=general|locations|customer|customer-locations|unsold&sort=units|net|sales&search=`
  y `/reports/products/:id/export`. Se auditan como `REPORT_EXPORTED`.
- **Piezas reales**: cantidad × piezas de la presentación. **Una sola regla** con Reportes de ventas: `saleLines`
  (`src/reports/sale-lines.ts`). Las anuladas no entran y la devolución resta el día en que se hace, así que los montos coinciden.
- Una devolución no descuenta del número de ventas. Las ventas no se suman por filas (una venta lleva varios productos): el total son
  ventas distintas.
- **Sin ventas**: productos activos con 0 piezas netas en el periodo, primero los que más stock tienen.

## Compras y proveedores

Código en `src/purchases` y `src/files`. **Admin**: todo. **Inventario**: proveedores, y registrar y recibir compras de su sede,
sin ver costos ni montos (la API no los envía). Admin Sucursal y Vendedor no entran.

- **Compra** (`COM-000001`): PEDIDA (`ORDERED`) → RECIBIDA (`RECEIVED`) o ANULADA (`CANCELLED`). El stock entra solo al recibir, con
  lo que realmente llegó, y el total se recalcula con eso. `total = null` significa que faltan costos.
- **Anular** una recibida (solo Admin) saca el stock con un movimiento `PURCHASE_CANCEL`; si ya se vendió, no se puede. Con pagos
  vigentes, primero se anulan los pagos.
- **Pagos** (`PAG-000001`): a una compra o repartidos desde la deuda más antigua (`supplier_payment_allocations`). No se editan ni se
  borran (trigger): se anulan con motivo. No mueven la caja de ventas.
- **Deuda** = compras recibidas − pagos vigentes. Se calcula siempre, no se guarda. Un pedido que no llegó no es deuda.
- **Costo del producto**: `POST /purchases/:id/product-costs` actualiza el costo de cada presentación en proporción a sus unidades y
  lo deja en el historial de precios. `GET` muestra costo anterior y nuevo.
- Orden de bloqueos: proveedor → compra → stock.

### Fotos y documentos (Supabase Storage)

- Buckets **privados** `product-images` y `purchase-files`: los crea la migración `20261227000000_purchases`.
- Variables `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` (solo en el servidor). Sin ellas todo funciona, pero sin fotos.
- El navegador comprime (máx. 1200 px, menos de 300 KB) y sube a `POST /files`; la API comprueba el tipo real y el tamaño (PDF hasta
  3 MB) y entrega direcciones firmadas que vencen.
- Tabla `files`: borrar solo oculta (`deleted_at`). La factura la ven el Admin y quien la subió, porque muestra costos.

## Módulo de Caja (arqueo)

- Cada usuario que vende abre su **turno de caja** (`cash_sessions`) con el efectivo inicial.
  **Sin caja abierta no se puede vender** (409, `code: CASH_NOT_OPEN`) y solo puede haber una abierta por
  usuario (índice único). Cada venta guarda su `cash_session_id`.
- **Esperado** = inicial + ventas − devoluciones + cobros de crédito + entradas − retiros. Al cerrar se guarda
  lo esperado, lo contado, la diferencia y el resumen del turno (`src/cash/cash-math.ts`).
- **Entradas y retiros** (`cash_movements`) con motivo obligatorio; no se editan ni se borran (trigger).
- **Una caja cerrada no se reabre** ni cambia (trigger): el Admin solo puede dejarle una nota.
- **Anular una venta:** si su turno sigue abierto, deja de sumar en ese turno. Si ya cerró, el efectivo sale
  como devolución de la caja abierta de quien anula (debe tener una en esa sede).
- Los movimientos `CREDIT_PAYMENT` son los abonos de clientes. De una venta a crédito solo suma la parte en efectivo.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/cash/current` | Mi caja abierta (`{ session: null }` si no hay) |
| POST | `/cash/open`, `/cash/movements`, `/cash/close` | Abrir, registrar entrada/retiro y cerrar |
| GET | `/cash/sessions` | Historial con filtros (Admin: todas las sedes; Admin Sucursal: la suya) |
| GET | `/cash/sessions/:id`, `/cash/sessions/:id/pdf` | Detalle y arqueo en PDF |
| PUT | `/cash/sessions/:id/admin-note` | Nota de corrección (Admin) |
