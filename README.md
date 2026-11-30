# Reviu

Plataforma de avaliações verificadas por QR code (multi-restaurante).

- `index.html`: app único (cliente, garçom, painel do restaurante, diretório).
- `api/`: funções da Vercel (Node) que falam com o Neon (Postgres).
- Variáveis de ambiente: `DATABASE_URL`, `AUTH_SECRET`, `ENC_KEY` (base64, 32 bytes).
- Rotas: `/` diretório e cadastro; `/{slug}` app do restaurante; `/{slug}#painel` painel.
