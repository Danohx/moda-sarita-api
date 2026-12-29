import express, { Router } from "express";
import { postEventoResend } from "../controllers/campanas.controller.js";
import { useInternalDb } from "../middleware/dbContext.js";

const router = Router();

// Sin sesión: la autenticidad la da la firma, que se calcula sobre el cuerpo
// original. Por eso se monta antes de express.json().
router.post("/", express.raw({ type: "*/*", limit: "256kb" }), useInternalDb, postEventoResend);

export default router;
