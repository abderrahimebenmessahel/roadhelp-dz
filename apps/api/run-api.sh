#!/usr/bin/env bash
export DATABASE_URL="postgresql://roadhelp:change-me-local-only@localhost:5432/roadhelp"
export REDIS_URL="redis://localhost:6379/0"
export JWT_ACCESS_SECRET="dev-access-secret-long-enough-32-chars"
export JWT_ISSUER="roadhelp-dz"
export JWT_AUDIENCE="roadhelp-dz"
export API_PUBLIC_URL="http://localhost:4000"
export EMERGENCY_NUMBERS="الحماية المدنية|Protection Civile|14;الدرك الوطني|Gendarmerie Nationale|1055;الشرطة|Police Nationale|17"
export SEED_BASE_FARE_MINOR=120000
export SEED_PER_KM_MINOR=450
export SEED_MIN_FARE_MINOR=80000
export SEED_MAX_FARE_MINOR=800000
export SEED_CANCEL_FEE_MINOR=30000
export SEED_GRACE_WINDOW_SECONDS=120
export SEED_NIGHT_SURCHARGE_BP=2000
export SEED_REMOTE_SURCHARGE_BP=1500
export DOCUMENT_STORAGE=memory
export LOG_LEVEL=debug
exec ./node_modules/.bin/tsx src/main.ts
