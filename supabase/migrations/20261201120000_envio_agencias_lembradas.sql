-- Agência de postagem lembrada por transportadora, para a compra automática da etiqueta quando o pedido fica
-- "Pronto para envio" (serviços como Loggi Ponto e Jadlog exigem agência). Chave: id da transportadora no
-- Melhor Envio; valor: { "id": <agência>, "label": "<nome e endereço>" }. Preenchida ao contratar um frete.
alter table public.store_shipping_settings
  add column if not exists posting_agencies jsonb not null default '{}'::jsonb;
