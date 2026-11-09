import { Module } from "@nestjs/common";
import { DiagnosticController } from "./diagnostic.controller.js";

@Module({
  controllers: [DiagnosticController],
})
export class DiagnosticModule {}
