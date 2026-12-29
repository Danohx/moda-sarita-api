import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";

// RUTAS
import { origenPermitido } from "./config/origenes.js";
import { cabecerasSeguridad } from "./middleware/seguridad.js";
import authRoutes from "./routes/auth.routes.js";
import securityRoutes from "./routes/security.routes.js";
import suscripcionRoutes from "./routes/suscripcion.routes.js";
import categoriasRoutes from "./routes/categorias.routes.js";
import tallasRoutes from "./routes/tallas.routes.js";
import coloresRoutes from "./routes/colores.routes.js";
import variantesRoutes from "./routes/variantes.routes.js";
import productosRoutes from "./routes/productos.routes.js";
import inventarioRoutes from "./routes/inventario.routes.js";
import proveedoresRoutes from "./routes/proveedores.routes.js";
import clientesRoutes from "./routes/clientes.routes.js";
import clientesExtrasRoutes from "./routes/clientesExtras.routes.js";
import cuentaRoutes from "./routes/cuenta.routes.js";
import checkoutRoutes from "./routes/checkout.routes.js";
import ventasRoutes from "./routes/ventas.routes.js";
import corteCajaRoutes from "./routes/corteCaja.routes.js";
import dashboardRoutes from "./routes/dashboard.routes.js";
import monitoringRoutes from "./routes/monitoring.routes.js";
// import backupsRoutes from "./routes/backups.routes.js";
import maintenanceRoutes from "./routes/maintenance.routes.js";
import auditLogsRoutes from "./routes/auditLogs.routes.js";
import pedidosRoutes from "./routes/pedidos.routes.js";
import configuracionRoutes from "./routes/configuracion.routes.js";
import reportesRoutes from "./routes/reportes.routes.js";
import contenidoRoutes from "./routes/contenido.routes.js";
import contactoRoutes from "./routes/contacto.routes.js";
import marketingRoutes from "./routes/marketing.routes.js";
import marketingCronRoutes from "./routes/marketingCron.routes.js";
import correoEventosRoutes from "./routes/correoEventos.routes.js";
import alexaOAuthRoutes from "./routes/alexaOAuth.routes.js";
import tiendaRoutes from "./routes/tienda.routes.js";
import creditoRoutes from "./routes/credito.routes.js";
import creditoCronRoutes from "./routes/creditoCron.routes.js";
import pedidosCronRoutes from "./routes/pedidosCron.routes.js";
import mercadoPagoRoutes from "./routes/mercadoPago.routes.js";
import avisosCronRoutes from "./routes/avisosCron.routes.js";
import analiticaRoutes from "./routes/analitica.routes.js";

const app = express();

app.set("trust proxy", 1);

app.disable("x-powered-by");
app.use(cabecerasSeguridad);
app.use("/api/marketing/eventos-correo", correoEventosRoutes);
app.use(express.json());
app.use(cookieParser());

app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin) return callback(null, true);

      if (origenPermitido(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Bloqueado por CORS: Tu origen no tiene permiso."));
      }
    },

    credentials: true,
    maxAge: 600,
  }),
);

// Health
app.get("/", (req, res) => res.send("API Moda Sarita v1.0.0 âœ…"));

// âœ… Montaje de rutas
app.use("/api/auth", authRoutes);
app.use("/api/security", securityRoutes);
app.use("/api/suscripcion", suscripcionRoutes);
app.use("/api/categorias", categoriasRoutes);
app.use("/api/tallas", tallasRoutes);
app.use("/api/colores", coloresRoutes);
app.use("/api/variantes", variantesRoutes);
app.use("/api/productos", productosRoutes);
app.use("/api/inventario", inventarioRoutes);
app.use("/api/proveedores", proveedoresRoutes);
app.use("/api/clientes", clientesExtrasRoutes);
app.use("/api/clientes", clientesRoutes);
app.use("/api/cuenta", cuentaRoutes);
app.use("/api/checkout", checkoutRoutes);
app.use("/api/ventas", ventasRoutes);
app.use("/api/corte-caja", corteCajaRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/monitoring", monitoringRoutes);
// app.use("/api/backups", backupsRoutes);
app.use("/api/maintenance", maintenanceRoutes);
app.use("/api/audit-logs", auditLogsRoutes);
app.use("/api/pedidos", pedidosRoutes);
app.use("/api/configuracion", configuracionRoutes);
app.use("/api/reportes", reportesRoutes);
app.use("/api/contenido", contenidoRoutes);
app.use("/api/contacto", contactoRoutes);
app.use("/api/marketing", marketingRoutes);
app.use("/api/alexa/oauth", alexaOAuthRoutes);
app.use("/api/tienda", tiendaRoutes);
app.use("/api/creditos", creditoRoutes);
app.use("/api/cron/creditos", creditoCronRoutes);
app.use("/api/cron/pedidos", pedidosCronRoutes);
app.use("/api/cron/avisos", avisosCronRoutes);
app.use("/api/cron/marketing", marketingCronRoutes);
app.use("/api/mercado-pago", mercadoPagoRoutes);
app.use("/api/analitica", analiticaRoutes);

export default app;
