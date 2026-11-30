import 'dotenv/config';
import { Logger, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const logger = new Logger('Bootstrap');

  app.disable('x-powered-by');

  // Detrás de Vercel u otro proxy, req.ip sería la IP del proxy y el
  // limitador de intentos compartiría un único contador para todos.
  // Configura TRUST_PROXY=1 (número de saltos) solo si hay proxy delante.
  // En Vercel (VERCEL=1) la plataforma reescribe X-Forwarded-For con la IP real.
  const trustProxy = process.env.TRUST_PROXY || (process.env.VERCEL ? '1' : '');
  if (trustProxy) {
    const hops = Number(trustProxy);
    app.set('trust proxy', Number.isInteger(hops) ? hops : trustProxy);
  }

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      );
    }
    next();
  });

  if ((process.env.JWT_SECRET ?? '').length < 32) {
    logger.warn(
      'JWT_SECRET tiene menos de 32 caracteres. Usa un secreto aleatorio largo (p. ej. `openssl rand -base64 48`).',
    );
  }

  const configuredOrigins = process.env.FRONTEND_URL ?? '';
  const allowedOrigins = (
    configuredOrigins ||
    (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:5173')
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.listen(process.env.PORT ?? 4000, '0.0.0.0');
}
bootstrap();
