import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PlayPanel, summary } from "./panel";

afterEach(cleanup);

const empty = summary.parse({
  students: 0, active: 0, inactive: 0, started: 0, completed: 0,
  certificates: 0, progress: 0, email: 0, whatsapp: 0, received: 0,
  applied: 0, waiting: 0, review: 0, erased: 0, recent: [],
});

it("distingue a fila de adesões da homologação acadêmica", () => {
  const { rerender } = render(<PlayPanel stats={empty} />);
  expect(screen.getByText("Aguardando o primeiro evento de teste.")).toBeTruthy();
  rerender(<PlayPanel stats={empty} registrations />);
  expect(screen.getByText("Ainda não há solicitações de cadastro.")).toBeTruthy();
  expect(screen.queryByText("Progresso médio")).toBeNull();
  expect(screen.queryByText(/revisão LGPD/)).toBeNull();
});

it("mostra a retirada sem dar por concluída a exclusão do contato comercial", () => {
  const contact = "55555555-5555-4555-8555-555555555555";
  const time = "2026-12-30T18:00:00.000Z";
  const stats = summary.parse({
    ...empty, received: 1, erased: 1, privacy_open: 1,
    privacy_cases: [{ contact_id: contact, withdrawn_at: time }],
    recent: [{ event_type: "student.updated", state: "erased", received_at: time,
      id: "44444444-4444-4444-8444-444444444444" }],
  });
  render(<PlayPanel stats={stats} registrations />);
  expect(screen.getByText("Retirada de autorização")).toBeTruthy();
  expect(screen.getByText("Sem vínculo ativo")).toBeTruthy();
  expect(screen.queryByText("Dados apagados")).toBeNull();
  expect(screen.getByRole("link", { name: /Revisar contato/ }).getAttribute("href"))
    .toBe("/app/contacts/" + contact);
  expect(screen.getByRole("link", { name: /Consultar solicitações/ }).getAttribute("href"))
    .toBe("/app/lgpd/requests");
});
