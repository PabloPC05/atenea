export function puertoLibre(): Promise<number>;
export function queFalta(entorno?: Record<string, string | undefined>): string | null;
export function montar(opciones?: { rutaPuerta?: string }): Promise<{
    web: string;
    api: string;
    rutaPuerta: string;
    puertoCaddy: number;
    correo: {
        cuentas: {
            alta(datos: Record<string, unknown>): { cuenta: { id: string } };
            autorizar(id: string): { estado: string; url: string };
        };
    };
    codigoDeArranque(): string | null;
    salida(): { puerta: string; caddy: string; archivos: string };
    cerrar(): Promise<void>;
}>;
