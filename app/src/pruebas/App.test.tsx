// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../App';

vi.mock('../api', () => ({
  estadoConexion: vi.fn(),
  emparejar: vi.fn(),
  cerrarSesion: vi.fn(),
  correoCuentas: vi.fn(),
  correoCarpetas: vi.fn(),
  correoListar: vi.fn(),
  correoLeer: vi.fn(),
  correoEnviar: vi.fn(),
  correoResponder: vi.fn(),
  correoMarcar: vi.fn(),
  correoMover: vi.fn(),
  correoBorrar: vi.fn(),
  archivosListar: vi.fn(),
  archivosDescargar: vi.fn(),
  archivosSubir: vi.fn(),
  archivosCrearCarpeta: vi.fn(),
  archivosMover: vi.fn(),
  archivosBorrar: vi.fn(),
  archivosCompartir: vi.fn(),
  archivosEnlaces: vi.fn(),
  espaciosListar: vi.fn(),
  espaciosManifiesto: vi.fn(),
  syncPerfilesListar: vi.fn(),
  syncPerfilGuardar: vi.fn(),
  syncPerfilBorrar: vi.fn(),
  syncPlanificar: vi.fn(),
  syncEjecutar: vi.fn(),
}));

import * as api from '../api';

const mockApi = vi.mocked(api);

describe('App unificada', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.correoCuentas.mockResolvedValue([]);
    mockApi.correoCarpetas.mockResolvedValue([]);
    mockApi.correoListar.mockResolvedValue({ correos: [], siguiente: null });
    mockApi.espaciosListar.mockResolvedValue({ disponible: false, espacios: [], aviso: null });
    mockApi.syncPerfilesListar.mockResolvedValue([]);
  });

  it('sin emparejar enseña la pantalla de emparejamiento', async () => {
    mockApi.estadoConexion.mockResolvedValue({ emparejado: false, conectado: false });
    render(<App />);
    expect(await screen.findByText('Emparejar este dispositivo')).toBeTruthy();
    expect(screen.getByPlaceholderText('ABCD-2345')).toBeTruthy();
    expect(screen.getByLabelText(/Dirección de la API/i)).toBeTruthy();
  });

  it('emparejado abre Correo y la navegación lleva a Archivos y Sincronización', async () => {
    mockApi.estadoConexion.mockResolvedValue({
      emparejado: true,
      conectado: true,
      servidor: 'https://atenea.ejemplo.com',
      nombre: 'Portatil',
      permisos: 'leer,enviar,gestionar',
    });
    mockApi.correoCuentas.mockResolvedValue([
      {
        id: 'cuenta-1',
        correo: 'ana@ejemplo.com',
        nombre: 'Ana',
        tipo: 'imap',
        estado: 'al día',
        error: null,
        remitentes: [],
        carpetas: [],
      },
    ]);
    mockApi.correoCarpetas.mockResolvedValue([
      {
        cuenta: 'ana@ejemplo.com',
        carpetas: [{ ruta: 'entrada', nombre: 'Recibidos', uso: 'entrada', no_leidos: 1 }],
      },
    ]);
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Correo' })).toBeTruthy();
    expect(await screen.findByText('Recibidos')).toBeTruthy();
    await waitFor(() => expect(mockApi.correoListar).toHaveBeenCalled());

    const botonArchivos = screen.getAllByRole('button', { name: /Archivos/i })[0];
    fireEvent.click(botonArchivos);
    expect(await screen.findByRole('heading', { name: 'Archivos y Espacios' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Bóveda' })).toBeTruthy();

    const botonSync = screen.getAllByRole('button', { name: /Sincronización/i })[0];
    fireEvent.click(botonSync);
    expect(await screen.findByRole('heading', { name: 'Sincronización' })).toBeTruthy();
    expect(screen.getByText('Nuevo perfil de sincronización')).toBeTruthy();
  });

  it('cambia el tema con el botón', async () => {
    mockApi.estadoConexion.mockResolvedValue({ emparejado: false, conectado: false });
    localStorage.clear();
    render(<App />);
    const boton = await screen.findByRole('button', { name: /Tema:/i });
    expect(boton.textContent).toContain('Tema: sistema');
    fireEvent.click(boton);
    await waitFor(() => expect(boton.textContent).toContain('Tema: claro'));
  });
});
