// La web de Archivos: lee la dirección del navegador, pide a la API lo que hace falta y pinta la pantalla.
//
// Todo va por el mismo origen y en rutas relativas (`/api/v1/archivos/…`), como pide el contrato (§3): la web no sabe
// su dominio. Las escrituras llevan su `Idempotency-Key` (la pone el cliente de la API) y un 401 lleva a la página de
// entrar de la puerta.

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX, TargetedDragEvent, TargetedMouseEvent, TargetedSubmitEvent } from 'preact';

import {
  buscar,
  crearEnlace,
  documentoPorRuta,
  escrituras,
  FalloApi,
  listarCarpeta,
  listarEnlaces,
  listarRecientes,
  listarEspacios,
  pedir,
  revocarEnlace,
  textoDeDocumento,
  usosDeDocumento,
  urlDeDescarga,
  urlDeVistaPrevia,
  vaciarPapelera,
  verPapelera,
  type Documento,
  type Elemento,
  type Espacio,
  type ElementoDePapelera,
  type Enlace,
  type Resultado,
  type Usos,
  type Evento,
  escucharEventos,
} from './api';
import { diasHasta, formatearFecha, formatearFechaHora, formatearTamano, ordenar, seVeEnLinea, tipoDeIcono, type CampoDeOrden, type Sentido } from './formato';
import { Icono } from './iconos';
import {
  BarraDeSubidas,
  BarraLateral,
  BotonCopiar,
  Detalles,
  Dialogo,
  ListaDePapelera,
  ListaDeRecientes,
  Migas,
  VistaDeCuadricula,
  VistaDeLista,
  type TareaDeSubida,
} from './piezas';
import { alClic, alMarcar, elegidos, SELECCION_VACIA, seleccionarTodo, type Seleccion } from './seleccion';
import { asegurarCarpetas, Cancelada, subirArchivo, TROZO_POR_DEFECTO } from './subidas';
import { carpetaDe, conBusqueda, espacioDe, ir, nombreDe, parsear, prefijo, urlDeCarpeta, urlDeEspacio, urlDeVista, type Vista } from './rutas';
import { SelectorDeEspacio, VistaDeEspacio } from './espacio';
import { avisarSinSesionAlPadre, estaEmbebido } from './embebido';

// --- el estado de la pantalla --------------------------------------------------------------------------------

type Estado =
  | { clase: 'cargando' }
  | { clase: 'error'; mensaje: string }
  | { clase: 'carpeta'; carpeta: string; elementos: Elemento[]; siguiente: string | null }
  | { clase: 'archivo'; documento: Documento; usos: Usos | null; enlaces: Enlace[]; texto: string | null; errorTexto: string | null }
  | { clase: 'busqueda'; consulta: string; resultados: Resultado[]; total: number }
  | { clase: 'recientes'; elementos: Documento[]; siguiente: string | null }
  | { clase: 'compartidos'; enlaces: Enlace[] }
  | { clase: 'papelera'; elementos: ElementoDePapelera[] };

type DialogoAbierto =
  | { clase: 'carpeta-nueva' }
  | { clase: 'renombrar'; elemento: Elemento }
  | { clase: 'mover' | 'copiar'; elementos: Elemento[] }
  | { clase: 'papelera'; elementos: Elemento[] }
  | { clase: 'compartir'; documento: Documento }
  | { clase: 'vaciar'; cuantos: number };

/** Los tipos de los que se puede enseñar el texto (el servidor los convierte): PDF no, que va en su visor. */
const CON_TEXTO = new Set(['texto', 'codigo', 'documento', 'hoja', 'presentacion']);

/** Cómo se llama lo que se está mirando cuando no hay un nombre mejor. */
const TITULO: Record<Vista['tipo'], string> = {
  carpeta: 'Mi unidad',
  ruta: 'Mi unidad',
  recientes: 'Recientes',
  compartidos: 'Compartidos por mí',
  papelera: 'Papelera',
};

/** El mensaje de un fallo, con la frase del servidor (que es la que se puede enseñar). */
function mensajeDe(error: unknown): string {
  if (error instanceof FalloApi) return error.message;
  if (error instanceof Error) return error.message;
  return 'Ha pasado algo que no se esperaba.';
}

/**
 * La portada de la puerta, que es a donde se manda a quien no tiene sesión (contrato §3, v0.7). Casi siempre `/`; si la web de
 * Atenea vive dentro de otra web del mismo dominio, el servidor pone la ruta de la puerta (la que le mandó `X-Atenea-Portada`) en
 * `<meta name="atenea-portada">`. Aquí se vuelve a validar: solo vale una ruta de **este** origen, y si no, `/`.
 */
export function portadaDeLaPuerta(): string {
  const contenido = document.querySelector('meta[name="atenea-portada"]')?.getAttribute('content') ?? '';
  const esRuta =
    contenido.length > 0 &&
    contenido.length <= 200 &&
    /^\/[A-Za-z0-9._~\-/]*$/.test(contenido) &&
    !contenido.startsWith('//') &&
    !contenido.split('/').some((tramo) => tramo === '..' || tramo === '.');
  return esRuta ? contenido : '/';
}

/** Lo que se hace con un 401: la página de entrar de la puerta, que es la del dueño. */
function alPerderLaSesion(): boolean {
  avisarSinSesionAlPadre();
  window.location.assign(portadaDeLaPuerta());
  return true;
}

/** Si el fallo es que no hay sesión, se va a entrar; si no, se cuenta. */
export function alFallo(error: unknown, contar: (mensaje: string) => void): void {
  if (error instanceof FalloApi && error.estado === 401) {
    alPerderLaSesion();
    return;
  }
  contar(mensajeDe(error));
}

/** El archivo, con sus usos y sus enlaces, para la pantalla de verlo. */
async function leerArchivo(ruta: string): Promise<Estado> {
  const documento = await documentoPorRuta(ruta);
  const [usos, enlaces] = await Promise.allSettled([usosDeDocumento(documento.id), listarEnlaces()]);
  let texto: string | null = null;
  let errorTexto: string | null = null;
  const tipo = tipoDeIcono({ tipo: 'archivo', titulo: documento.titulo });
  if (CON_TEXTO.has(tipo)) {
    try {
      texto = (await textoDeDocumento(documento.id, 20_000)).texto;
    } catch (error) {
      errorTexto = mensajeDe(error);
    }
  }
  return {
    clase: 'archivo',
    documento,
    usos: usos.status === 'fulfilled' ? usos.value : null,
    enlaces: enlaces.status === 'fulfilled' ? enlaces.value.elementos.filter((enlace) => enlace.documento === documento.id) : [],
    texto,
    errorTexto,
  };
}

// --- los archivos de un arrastre (también carpetas enteras) ---------------------------------------------------

type Pareja = { archivo: File; carpeta: string };

/** Lee una entrada de un arrastre: un archivo o una carpeta entera, con las carpetas de dentro. */
async function leerEntrada(entrada: FileSystemEntry, carpeta: string, salida: Pareja[]): Promise<void> {
  if (entrada.isFile) {
    const archivo = await new Promise<File>((listo, mal) => (entrada as FileSystemFileEntry).file(listo, mal));
    salida.push({ archivo, carpeta });
    return;
  }
  if (entrada.isDirectory) {
    const destino = carpeta === '' ? entrada.name : `${carpeta}/${entrada.name}`;
    const lector = (entrada as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const hijos = await new Promise<FileSystemEntry[]>((listo, mal) => lector.readEntries(listo, mal));
      if (hijos.length === 0) break;
      for (const hijo of hijos) await leerEntrada(hijo, destino, salida);
    }
  }
}

/** Lo que se ha soltado encima de la web, con la carpeta en la que va cada cosa. */
async function parejasDeArrastre(transferencia: DataTransfer, carpeta: string): Promise<Pareja[]> {
  const salida: Pareja[] = [];
  const entradas: FileSystemEntry[] = [];
  for (const elemento of Array.from(transferencia.items ?? [])) {
    const entrada = elemento.webkitGetAsEntry?.() ?? null;
    if (entrada) entradas.push(entrada);
  }
  if (entradas.length === 0) {
    for (const archivo of Array.from(transferencia.files ?? [])) salida.push({ archivo, carpeta });
    return salida;
  }
  for (const entrada of entradas) await leerEntrada(entrada, carpeta, salida);
  return salida;
}

/** Los archivos de un `<input type="file">` (con `webkitdirectory`, cada uno con su carpeta relativa). */
function parejasDelInput(archivos: FileList, carpeta: string): Pareja[] {
  return Array.from(archivos).map((archivo) => {
    const relativa = (archivo as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
    const carpetaRelativa = relativa.includes('/') ? relativa.slice(0, relativa.lastIndexOf('/')) : '';
    return { archivo, carpeta: carpetaRelativa === '' ? carpeta : `${carpeta}${carpeta === '' ? '' : '/'}${carpetaRelativa}` };
  });
}

/**
 * La carpeta de una ruta que puede ser una carpeta o un archivo: si ya se ha visto que es una carpeta, es ella; si no, se
 * toma por un archivo y la carpeta es la de arriba.
 */
function carpetaSabida(ruta: string, carpetas: Set<string>): string {
  return carpetas.has(ruta) ? ruta : carpetaDe(ruta);
}

/**
 * Lo que el servidor ya sabe de la ruta con la que se cargó la página: lo pone en el `index.html` (`<meta
 * name="atenea-que-es">`), porque una dirección (`/archivos/<ruta>`) no distingue una carpeta de un archivo y
 * preguntarlo por la API deja un 422 en la consola cada vez que se recarga una carpeta.
 */
function carpetasQueDiceElServidor(): string[] {
  const tipo = document.querySelector('meta[name="atenea-que-es"]')?.getAttribute('content') ?? '';
  if (tipo !== 'carpeta') return [];
  const { vista } = parsear(window.location.pathname, window.location.search);
  return vista.tipo === 'ruta' ? [vista.ruta] : [];
}

/** Lo mismo, una vez: el `<meta>` que pone el servidor no cambia en toda la visita. */
const CARPETAS_QUE_DICE_EL_SERVIDOR = carpetasQueDiceElServidor();

// --- la aplicación -------------------------------------------------------------------------------------------

export function App() {
  const embebido = estaEmbebido();
  const [lugar, setLugar] = useState(() => parsear(window.location.pathname, window.location.search));
  const vista = lugar.vista;
  const consulta = lugar.consulta;
  const [datos, setDatos] = useState<Estado>({ clase: 'cargando' });
  /** De qué dirección son los datos pintados: mientras se carga otra, los de antes ya no valen para actuar. */
  const [datosDe, setDatosDe] = useState<typeof lugar | null>(null);
  const [seleccion, setSeleccion] = useState<Seleccion>(SELECCION_VACIA);
  const [campo, setCampo] = useState<CampoDeOrden>('nombre');
  const [sentido, setSentido] = useState<Sentido>('asc');
  const [cuadricula, setCuadricula] = useState(false);
  const [dialogo, setDialogo] = useState<DialogoAbierto | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lateralAbierta, setLateralAbierta] = useState(false);
  const [subidas, setSubidas] = useState<TareaDeSubida[]>([]);
  const [soltando, setSoltando] = useState(false);
  const [busqueda, setBusqueda] = useState(consulta);
  const [espacios, setEspacios] = useState<Espacio[]>([]);
  const [espacioActual, setEspacioActual] = useState(() => espacioDe(window.location.search));
  const enEspacio = espacioActual !== '' && espacioActual !== 'boveda';

  const generacion = useRef(0);
  /** Cuándo se empezó a leer lo que se ve: lo que pasó antes ya está en la pantalla. */
  const cargaEmpezada = useRef(0);
  const controles = useRef(new Map<string, AbortController>());
  const entradaArchivos = useRef<HTMLInputElement>(null);
  const entradaCarpeta = useRef<HTMLInputElement>(null);
  /** Las carpetas que ya se saben carpetas: una dirección (`/archivos/<ruta>`) no distingue una carpeta de un archivo. */
  const carpetasSabidas = useRef(new Set<string>(CARPETAS_QUE_DICE_EL_SERVIDOR));

  // La dirección no distingue una carpeta de un archivo (las dos son `/archivos/<ruta>`): manda lo que se está
  // viendo. Mientras carga, se usa lo que se pueda sacar de la dirección.
  const carpetaActual =
    datosDe === lugar && datos.clase === 'carpeta'
      ? datos.carpeta
      : datosDe === lugar && datos.clase === 'archivo'
        ? carpetaDe(datos.documento.ruta)
        : vista.tipo === 'carpeta'
          ? vista.carpeta
          : vista.tipo === 'ruta'
            ? carpetaSabida(vista.ruta, carpetasSabidas.current)
            : '';

  /** La carpeta de la que se recargan las cosas cuando llega un evento o se acaba una subida. */
  const recargar = useRef<() => void>(() => {});

  // --- leer lo que pide la dirección ---

  const cargar = useCallback(async (): Promise<void> => {
    const mia = ++generacion.current;
    cargaEmpezada.current = Date.now();
    const pon = (estado: Estado): void => {
      if (generacion.current !== mia) return;
      setDatos(estado);
      setDatosDe(lugar);
    };
    const abrirCarpeta = async (carpeta: string): Promise<Elemento[]> => {
      const listado = await listarCarpeta(carpeta);
      carpetasSabidas.current.add(listado.carpeta);
      for (const elemento of listado.elementos) {
        if (elemento.tipo === 'carpeta') carpetasSabidas.current.add(elemento.ruta);
      }
      pon({ clase: 'carpeta', carpeta: listado.carpeta, elementos: listado.elementos, siguiente: listado.siguiente });
      return listado.elementos;
    };

    setError(null);
    try {
      if (enEspacio) {
        pon({ clase: 'cargando' });
        return;
      }
      if (consulta.trim() !== '') {
        const encontrado = await buscar(consulta.trim());
        pon({ clase: 'busqueda', consulta: consulta.trim(), resultados: encontrado.resultados, total: encontrado.total });
        return;
      }
      if (vista.tipo === 'carpeta') {
        await abrirCarpeta(vista.carpeta);
        return;
      }
      if (vista.tipo === 'ruta') {
        // La misma forma de dirección sirve para una carpeta y para un archivo (así un enlace directo a cualquiera de
        // los dos funciona y se puede recargar). Se pregunta primero por el **archivo** y, si contesta que eso es una
        // carpeta (422), se lista: es una petición donde antes había dos y un 404 en la consola de cada ficha.
        if (carpetasSabidas.current.has(vista.ruta)) {
          await abrirCarpeta(vista.ruta);
          return;
        }
        try {
          pon(await leerArchivo(vista.ruta));
          return;
        } catch (fallo) {
          if (!(fallo instanceof FalloApi) || fallo.estado !== 422) throw fallo;
        }
        await abrirCarpeta(vista.ruta);
        return;
      }
      if (vista.tipo === 'recientes') {
        const recientes = await listarRecientes();
        pon({ clase: 'recientes', elementos: recientes.elementos, siguiente: recientes.siguiente });
        return;
      }
      if (vista.tipo === 'compartidos') {
        pon({ clase: 'compartidos', enlaces: (await listarEnlaces()).elementos });
        return;
      }
      pon({ clase: 'papelera', elementos: (await verPapelera()).elementos });
    } catch (fallo) {
      if (generacion.current !== mia) return;
      alFallo(fallo, (mensaje) => pon({ clase: 'error', mensaje }));
    }
  }, [lugar, enEspacio]);

  recargar.current = () => void cargar();

  // La dirección manda: si el navegador la cambia (atrás, adelante, un enlace), se vuelve a leer.
  useEffect(() => {
    const alCambiar = (): void => {
      setLugar(parsear(window.location.pathname, window.location.search));
      setEspacioActual(espacioDe(window.location.search));
      setSeleccion(SELECCION_VACIA);
      setLateralAbierta(false);
    };
    window.addEventListener('popstate', alCambiar);
    return () => window.removeEventListener('popstate', alCambiar);
  }, []);

  // Los espacios configurados: con solo la bóveda el selector no se enseña.
  useEffect(() => {
    let vivo = true;
    listarEspacios()
      .then((lista) => {
        if (vivo) setEspacios(lista);
      })
      .catch(() => {
        /* sin espacios la bóveda sigue funcionando */
      });
    return () => {
      vivo = false;
    };
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    setBusqueda(consulta);
  }, [consulta]);

  // Los eventos (§8): la carpeta abierta se actualiza sola cuando algo cambia en otro sitio. La conexión es una sola
  // (se abre al entrar y se cierra al salir); lo que se está mirando se lee de una referencia, para no reabrirla con
  // cada pintado.
  const carpetaQueSeVe = useRef('');
  const archivoQueSeVe = useRef<string | null>(null);
  carpetaQueSeVe.current = carpetaActual;
  archivoQueSeVe.current = datos.clase === 'archivo' ? datos.documento.id : null;

  useEffect(() => {
    let espera: number | undefined;
    const parar = escucharEventos((evento: Evento) => {
      // Lo que pasó antes de leer la pantalla ya está en ella: los eventos del principio (el servidor manda lo que se
      // perdió) no vuelven a pedir nada. Las fechas vienen en segundos, así que se deja un margen de dos segundos: si
      // no, un cambio recién hecho se tomaría por pasado y la pantalla no se enteraría.
      if (Date.parse(evento.fecha) < cargaEmpezada.current - 2000) return;
      const carpeta = carpetaQueSeVe.current;
      const rutas = [evento.datos?.ruta, evento.datos?.de, evento.datos?.a].filter((valor): valor is string => typeof valor === 'string');
      const toca = rutas.some((ruta) => carpeta === '' || ruta === carpeta || ruta.startsWith(`${carpeta}/`));
      const esElArchivoAbierto = archivoQueSeVe.current !== null && evento.id === archivoQueSeVe.current;
      if (evento.tipo !== 'indice_adoptado' && !toca && !esElArchivoAbierto) return;
      // Un respiro: varios eventos seguidos se leen una vez.
      window.clearTimeout(espera);
      espera = window.setTimeout(() => recargar.current(), 250);
    });
    return () => {
      window.clearTimeout(espera);
      parar();
    };
  }, []);

  // --- lo que se puede hacer ---

  const elementos = datos.clase === 'carpeta' ? datos.elementos : [];
  const elegidosAhora = useMemo(() => elegidos(seleccion, elementos), [seleccion, elementos]);

  const contar = useCallback((mensaje: string) => setAviso(mensaje), []);

  const conLaApi = useCallback(
    async (accion: () => Promise<void>): Promise<boolean> => {
      setError(null);
      setAviso(null);
      try {
        await accion();
        return true;
      } catch (fallo) {
        alFallo(fallo, (mensaje) => setError(mensaje));
        return false;
      }
    },
    [],
  );

  const abrir = useCallback(
    (elemento: Elemento): void => {
      ir(urlDeCarpeta(elemento.ruta));
    },
    [],
  );

  const alSeleccionar = useCallback(
    (elemento: Elemento, evento: TargetedMouseEvent<HTMLElement>): void => {
      setSeleccion((antes) =>
        alClic(antes, elemento.ruta, elementos, { mayusculas: evento.shiftKey, control: evento.ctrlKey || evento.metaKey }),
      );
    },
    [elementos],
  );

  const alMarcarElemento = useCallback((elemento: Elemento, marcada: boolean): void => {
    setSeleccion((antes) => alMarcar(antes, elemento.ruta, marcada));
  }, []);

  const crearCarpeta = useCallback(
    async (nombre: string): Promise<void> => {
      const limpio = nombre.trim();
      if (limpio === '') return;
      const bien = await conLaApi(async () => {
        await escrituras.crearCarpeta(carpetaActual, limpio);
      });
      if (bien) {
        setDialogo(null);
        setAviso(`Carpeta «${limpio}» creada.`);
        void cargar();
      }
    },
    [carpetaActual, conLaApi, cargar],
  );

  const renombrar = useCallback(
    async (elemento: Elemento, nombre: string): Promise<void> => {
      const limpio = nombre.trim();
      if (limpio === '' || limpio === elemento.titulo) {
        setDialogo(null);
        return;
      }
      const bien = await conLaApi(async () => {
        await escrituras.mover({ ruta: elemento.ruta, nombre: limpio });
      });
      if (bien) {
        setDialogo(null);
        setAviso('Renombrado. Su ID no cambia.');
        void cargar();
      }
    },
    [conLaApi, cargar],
  );

  const moverOCopiar = useCallback(
    async (elementosElegidos: Elemento[], destino: string, que: 'mover' | 'copiar'): Promise<void> => {
      const bien = await conLaApi(async () => {
        for (const elemento of elementosElegidos) {
          if (que === 'mover') await escrituras.mover({ ruta: elemento.ruta, carpeta: destino });
          else await escrituras.copiar({ ruta: elemento.ruta, carpeta: destino });
        }
      });
      if (bien) {
        setDialogo(null);
        setSeleccion(SELECCION_VACIA);
        setAviso(`${que === 'mover' ? 'Movidos' : 'Copiados'} ${elementosElegidos.length === 1 ? '1 elemento' : `${elementosElegidos.length} elementos`}.`);
        void cargar();
      }
    },
    [conLaApi, cargar],
  );

  const aLaPapelera = useCallback(
    async (elementosElegidos: Elemento[]): Promise<void> => {
      const bien = await conLaApi(async () => {
        for (const elemento of elementosElegidos) await escrituras.aLaPapelera({ ruta: elemento.ruta });
      });
      if (bien) {
        setDialogo(null);
        setSeleccion(SELECCION_VACIA);
        setAviso('A la papelera: se puede recuperar durante 30 días.');
        void cargar();
      }
    },
    [conLaApi, cargar],
  );

  const recuperar = useCallback(
    async (elemento: ElementoDePapelera): Promise<void> => {
      const bien = await conLaApi(async () => {
        await escrituras.recuperar(elemento.id);
      });
      if (bien) {
        setAviso(`«${elemento.nombre}» ha vuelto a su sitio, con su mismo ID.`);
        void cargar();
      }
    },
    [conLaApi, cargar],
  );

  const vaciar = useCallback(async (): Promise<void> => {
    let eliminados = 0;
    const bien = await conLaApi(async () => {
      eliminados = (await vaciarPapelera()).eliminados;
    });
    if (bien) {
      setDialogo(null);
      setAviso(`Papelera vaciada: ${eliminados} ${eliminados === 1 ? 'elemento eliminado' : 'elementos eliminados'} para siempre.`);
      void cargar();
    }
  }, [conLaApi, cargar]);

  const compartir = useCallback(
    async (documento: Documento, caduca: number, usos: number): Promise<Enlace | null> => {
      setError(null);
      let enlace: Enlace | null = null;
      const bien = await conLaApi(async () => {
        enlace = await crearEnlace({ id: documento.id, caduca, usos });
      });
      return bien ? enlace : null;
    },
    [conLaApi],
  );

  const revocar = useCallback(
    async (id: string): Promise<void> => {
      const bien = await conLaApi(async () => {
        await revocarEnlace(id);
      });
      if (bien) {
        setAviso('Enlace revocado: la siguiente petición ya no vale.');
        void cargar();
      }
    },
    [conLaApi, cargar],
  );

  // --- las subidas ---

  const cambiarTarea = useCallback((clave: string, cambios: Partial<TareaDeSubida>): void => {
    setSubidas((antes) => antes.map((tarea) => (tarea.clave === clave ? { ...tarea, ...cambios } : tarea)));
  }, []);

  const subir = useCallback(
    async (parejas: Pareja[]): Promise<void> => {
      if (parejas.length === 0) return;
      setError(null);
      const nuevas: TareaDeSubida[] = parejas.map((pareja, indice) => ({
        clave: `${Date.now().toString(36)}-${indice}-${pareja.archivo.name}`,
        nombre: pareja.archivo.name,
        carpeta: pareja.carpeta,
        total: pareja.archivo.size,
        hechos: 0,
        estado: 'esperando',
      }));
      setSubidas((antes) => [...antes, ...nuevas]);

      const cola = [...nuevas];
      const trabajar = async (): Promise<void> => {
        for (;;) {
          const tarea = cola.shift();
          if (!tarea) return;
          const pareja = parejas.find((candidata, indice) => nuevas[indice]?.clave === tarea.clave);
          if (!pareja) continue;
          const control = new AbortController();
          controles.current.set(tarea.clave, control);
          cambiarTarea(tarea.clave, { estado: 'subiendo' });
          try {
            await asegurarCarpetas(pedir, tarea.carpeta);
            await subirArchivo({
              archivo: pareja.archivo,
              carpeta: tarea.carpeta,
              nombre: pareja.archivo.name,
              cliente: pedir,
              trozo: TROZO_POR_DEFECTO,
              senal: control.signal,
              avisar: (recibidos) => cambiarTarea(tarea.clave, { hechos: recibidos }),
            });
            cambiarTarea(tarea.clave, { estado: 'hecha', hechos: tarea.total });
          } catch (fallo) {
            if (fallo instanceof Cancelada) cambiarTarea(tarea.clave, { estado: 'cancelada' });
            else cambiarTarea(tarea.clave, { estado: 'fallo', error: mensajeDe(fallo) });
          } finally {
            controles.current.delete(tarea.clave);
          }
        }
      };
      await Promise.all([trabajar(), trabajar()]);
      void cargar();
    },
    [cambiarTarea, cargar],
  );

  const cancelarSubida = useCallback((clave: string): void => {
    controles.current.get(clave)?.abort();
  }, []);

  // --- los atajos del teclado ---

  useEffect(() => {
    const alPulsar = (evento: KeyboardEvent): void => {
      if (dialogo !== null) return;
      const objetivo = evento.target as HTMLElement | null;
      if (objetivo && (objetivo.tagName === 'INPUT' || objetivo.tagName === 'TEXTAREA' || objetivo.isContentEditable)) return;
      const conMeta = evento.ctrlKey || evento.metaKey;

      if (evento.key === 'Escape') {
        setSeleccion(SELECCION_VACIA);
        return;
      }
      if (datos.clase !== 'carpeta') return;
      if (evento.key === 'Delete' || evento.key === 'Backspace') {
        if (elegidosAhora.length === 0) return;
        evento.preventDefault();
        setDialogo({ clase: 'papelera', elementos: elegidosAhora });
        return;
      }
      if (evento.key === 'F2' && elegidosAhora.length === 1) {
        evento.preventDefault();
        setDialogo({ clase: 'renombrar', elemento: elegidosAhora[0] as Elemento });
        return;
      }
      if (conMeta && evento.key.toLowerCase() === 'a') {
        evento.preventDefault();
        setSeleccion(seleccionarTodo(datos.elementos));
        return;
      }
      if (conMeta && evento.shiftKey && evento.key.toLowerCase() === 'n') {
        evento.preventDefault();
        setDialogo({ clase: 'carpeta-nueva' });
      }
    };
    document.addEventListener('keydown', alPulsar);
    return () => document.removeEventListener('keydown', alPulsar);
  }, [datos, dialogo, elegidosAhora]);

  // --- lo que se pinta ---

  const enCarpeta = datos.clase === 'carpeta';
  const ordenados = useMemo(() => (enCarpeta ? ordenar(datos.elementos, campo, sentido) : []), [enCarpeta, datos, campo, sentido]);

  const proponerOrden = (nuevoCampo: CampoDeOrden, nuevoSentido: Sentido): void => {
    setCampo(nuevoCampo);
    setSentido(nuevoSentido);
  };

  const alSoltar = async (evento: TargetedDragEvent<HTMLElement>): Promise<void> => {
    evento.preventDefault();
    setSoltando(false);
    const transferencia = evento.dataTransfer;
    if (!transferencia) return;
    const destino = vista.tipo === 'ruta' ? carpetaDe(vista.ruta) : carpetaActual;
    const parejas = await parejasDeArrastre(transferencia, destino);
    await subir(parejas);
  };

  const alBuscar = (evento: TargetedSubmitEvent<HTMLFormElement>): void => {
    evento.preventDefault();
    const destino = vista.tipo === 'compartidos' || vista.tipo === 'papelera' || vista.tipo === 'recientes' ? urlDeCarpeta('') : urlDeCarpeta(carpetaActual);
    ir(conBusqueda(destino, busqueda));
  };

  const contenido = ((): JSX.Element => {
    if (datos.clase === 'cargando') return <p class="cargando">Cargando…</p>;
    if (datos.clase === 'error') return <p class="aviso" role="alert">{datos.mensaje}</p>;

    if (datos.clase === 'carpeta') {
      return (
        <>
          <Migas carpeta={datos.carpeta} />
          <h1>{nombreDe(datos.carpeta) || 'Mi unidad'}</h1>
          {ordenados.length === 0 ? (
            <p class="vacio">
              Esta carpeta está vacía. Arrastra archivos aquí o pulsa «Subir» para empezar.
            </p>
          ) : cuadricula ? (
            <VistaDeCuadricula
              elementos={ordenados}
              seleccion={seleccion}
              alSeleccionar={alSeleccionar}
              alMarcar={alMarcarElemento}
              alAbrir={abrir}
              alOrdenar={proponerOrden}
              campo={campo}
              sentido={sentido}
            />
          ) : (
            <VistaDeLista
              elementos={ordenados}
              seleccion={seleccion}
              alSeleccionar={alSeleccionar}
              alMarcar={alMarcarElemento}
              alAbrir={abrir}
              alOrdenar={proponerOrden}
              campo={campo}
              sentido={sentido}
              alElegirTodos={(marcado) => setSeleccion(marcado ? seleccionarTodo(ordenados) : SELECCION_VACIA)}
            />
          )}
          {datos.siguiente !== null ? (
            <p>
              <button
                type="button"
                onClick={() =>
                  void conLaApi(async () => {
                    const mas = await listarCarpeta(datos.carpeta, datos.siguiente);
                    setDatos({ clase: 'carpeta', carpeta: datos.carpeta, elementos: [...datos.elementos, ...mas.elementos], siguiente: mas.siguiente });
                  })
                }
              >
                Cargar más
              </button>
            </p>
          ) : null}
        </>
      );
    }

    if (datos.clase === 'busqueda') {
      return (
        <>
          <h1>Resultados de «{datos.consulta}»</h1>
          <p class="pista">
            {datos.total === 0 ? 'Nada que enseñar.' : `${datos.total} ${datos.total === 1 ? 'resultado' : 'resultados'} por nombre o por el texto de los documentos.`}
          </p>
          {datos.resultados.length > 0 ? (
            <ul class="resultados">
              {datos.resultados.map((resultado) => (
                <li key={resultado.id}>
                  <a href={urlDeCarpeta(resultado.ruta)}>
                    <span class="icono">
                      <Icono tipo={tipoDeIcono({ tipo: 'archivo', titulo: resultado.titulo })} />
                    </span>
                    <span class="nombre">{resultado.titulo}</span>
                  </a>
                  <p class="pista">
                    {carpetaDe(resultado.ruta) || 'Mi unidad'} · {resultado.en === 'texto' ? 'en el texto' : 'en el nombre'}
                    {resultado.resumen ? ` · …${resultado.resumen}…` : ''}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      );
    }

    if (datos.clase === 'archivo') {
      const documento = datos.documento;
      const tipo = tipoDeIcono({ tipo: 'archivo', titulo: documento.titulo });
      return (
        <>
          <Migas carpeta={carpetaDe(documento.ruta)} />
          <div class="archivo-cabecera">
            <span class="icono">
              <Icono tipo={tipo} etiqueta={documento.titulo} />
            </span>
            <h1>{documento.titulo}</h1>
            <a class="boton-secundario" href={urlDeDescarga(documento.id)}>
              <span class="icono">
                <Icono tipo="descargar" />
              </span>{' '}
              Descargar
            </a>
            <button type="button" onClick={() => setDialogo({ clase: 'compartir', documento })}>
              <span class="icono">
                <Icono tipo="compartir" />
              </span>{' '}
              Compartir
            </button>
          </div>
          <p class="pista">
            {formatearTamano(documento.tamano)} · {formatearFechaHora(documento.fecha)}
          </p>
          {tipo === 'pdf' ? (
            <>
              <div class="previa">
                <iframe title={`Vista previa de ${documento.titulo}`} src={urlDeVistaPrevia(documento.id, prefijo())} />
              </div>
              <p class="pie-previa pista">
                ¿No se ve aquí?
                <a href={urlDeVistaPrevia(documento.id, prefijo())} target="_blank" rel="noopener">
                  Ábrelo en una pestaña nueva
                </a>
              </p>
            </>
          ) : tipo === 'imagen' && seVeEnLinea(documento.titulo) ? (
            <div class="previa">
              <img src={urlDeVistaPrevia(documento.id, prefijo())} alt={`Vista previa de ${documento.titulo}`} />
            </div>
          ) : datos.texto !== null ? (
            <div class="previa">
              <pre>{datos.texto}</pre>
            </div>
          ) : (
            <div class="previa">
              <p class="no-se-ve">
                {datos.errorTexto ??
                  (tipo === 'imagen'
                    ? 'Este tipo de imagen no se ve aquí (el navegador no la pinta sin ejecutar nada): descárgala para abrirla.'
                    : 'Este tipo de archivo no se ve aquí: descárgalo para abrirlo.')}
              </p>
            </div>
          )}
          <Detalles documento={documento} usos={datos.usos} enlaces={datos.enlaces} />
        </>
      );
    }

    if (datos.clase === 'recientes') {
      return (
        <>
          <h1>Recientes</h1>
          <p class="pista">Lo último que se ha tocado en cualquier carpeta, del más reciente al más antiguo.</p>
          {datos.elementos.length === 0 ? (
            <p class="vacio">Todavía no hay documentos. Sube algo o entra por «Mi unidad».</p>
          ) : (
            <ListaDeRecientes elementos={datos.elementos} />
          )}
          {datos.siguiente !== null ? (
            <p>
              <button
                type="button"
                onClick={() =>
                  void conLaApi(async () => {
                    const mas = await listarRecientes(datos.siguiente);
                    setDatos({ clase: 'recientes', elementos: [...datos.elementos, ...mas.elementos], siguiente: mas.siguiente });
                  })
                }
              >
                Cargar más
              </button>
            </p>
          ) : null}
        </>
      );
    }

    if (datos.clase === 'compartidos') {
      return (
        <>
          <h1>Compartidos por mí</h1>
          {datos.enlaces.length === 0 ? (
            <p class="vacio">Todavía no has compartido nada. Abre un archivo y pulsa «Compartir».</p>
          ) : (
            <table class="tabla">
              <caption class="oculto-visual">Los enlaces que has creado</caption>
              <thead>
                <tr>
                  <th>Qué</th>
                  <th class="col-fecha">Caduca</th>
                  <th>Usos</th>
                  <th>Estado</th>
                  <th>
                    <span class="oculto-visual">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {datos.enlaces.map((enlace) => (
                  <tr key={enlace.id}>
                    <td>{enlace.tipo === 'descarga' ? nombreDe(enlace.ruta ?? enlace.nombre ?? '') : `Subir a ${enlace.carpeta ?? 'Mi unidad'}`}</td>
                    <td class="col-fecha">{formatearFecha(enlace.caduca)}</td>
                    <td>
                      {enlace.usos_hechos} de {enlace.usos}
                    </td>
                    <td>{enlace.vivo ? 'Vale' : enlace.revocado !== null ? 'Revocado' : enlace.caducado ? 'Caducado' : 'Gastado'}</td>
                    <td>
                      {enlace.vivo || enlace.revocado === null ? (
                        <button type="button" onClick={() => void revocar(enlace.id)}>
                          <span class="icono">
                            <Icono tipo="revocar" />
                          </span>{' '}
                          Revocar
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      );
    }

    return (
      <>
        <h1>Papelera</h1>
        <p class="pista">
          Lo que se tira se puede recuperar durante 30 días. Después se purga solo, con su copia.
        </p>
        <div class="acciones">
          <button type="button" class="peligro" disabled={datos.elementos.length === 0} onClick={() => setDialogo({ clase: 'vaciar', cuantos: datos.elementos.length })}>
            <span class="icono">
              <Icono tipo="papelera" />
            </span>{' '}
            Vaciar papelera
          </button>
        </div>
        {datos.elementos.length === 0 ? (
          <p class="vacio">La papelera está vacía.</p>
        ) : (
          <ListaDePapelera elementos={datos.elementos} dias={(caduca) => diasHasta(caduca)} alRecuperar={(elemento) => void recuperar(elemento)} />
        )}
      </>
    );
  })();

  const tituloDeLaPantalla = enEspacio
    ? espacios.find((e) => e.id === espacioActual)?.nombre ?? espacioActual
    : datos.clase === 'carpeta'
      ? nombreDe(datos.carpeta) || TITULO.carpeta
      : datos.clase === 'archivo'
        ? datos.documento.titulo
        : TITULO[vista.tipo];

  return (
    <div class="app">
      <header class="cabecera">
        <button
          type="button"
          class="menu-lateral"
          aria-expanded={lateralAbierta}
          aria-controls="barra-lateral"
          onClick={() => setLateralAbierta((antes) => !antes)}
        >
          <span class="oculto-visual">Menú</span>
          <span class="icono">
            <Icono tipo="menu" />
          </span>
        </button>
        {embebido ? null : (
          <a class="marca" href={urlDeCarpeta('')} onClick={(evento) => { evento.preventDefault(); ir(urlDeCarpeta('')); }}>
            Archivos
          </a>
        )}
        <SelectorDeEspacio
          espacios={espacios}
          actual={espacioActual}
          alCambiar={(id) => ir(urlDeEspacio(id === 'boveda' ? '' : id, ''))}
        />
        <form class="buscador" role="search" onSubmit={alBuscar}>
          <input
            type="search"
            name="q"
            value={busqueda}
            onInput={(evento) => setBusqueda((evento.currentTarget as HTMLInputElement).value)}
            placeholder="Buscar por nombre o dentro del texto"
            aria-label="Buscar archivos"
          />
          <button type="submit">Buscar</button>
        </form>
        <div class="acciones-cabecera" hidden={enEspacio}>
          <button type="button" class="boton-principal" onClick={() => entradaArchivos.current?.click()}>
            <span class="icono">
              <Icono tipo="subir" />
            </span>{' '}
            Subir
          </button>
          <button type="button" onClick={() => setDialogo({ clase: 'carpeta-nueva' })}>
            <span class="icono">
              <Icono tipo="carpeta-nueva" />
            </span>{' '}
            Carpeta
          </button>
        </div>
        <input
          ref={entradaArchivos}
          type="file"
          multiple
          class="oculto-visual"
          aria-label="Archivos para subir"
          onChange={(evento) => {
            const entrada = evento.currentTarget as HTMLInputElement;
            if (entrada.files) void subir(parejasDelInput(entrada.files, carpetaActual));
            entrada.value = '';
          }}
        />
        <input
          ref={entradaCarpeta}
          type="file"
          multiple
          class="oculto-visual"
          aria-label="Una carpeta para subir"
          {...{ webkitdirectory: '' }}
          onChange={(evento) => {
            const entrada = evento.currentTarget as HTMLInputElement;
            if (entrada.files) void subir(parejasDelInput(entrada.files, carpetaActual));
            entrada.value = '';
          }}
        />
      </header>

      <div class="cuerpo">
        <BarraLateral vista={vista} abierta={lateralAbierta} alElegir={() => setLateralAbierta(false)} />
        <main
          class={soltando ? 'principal soltando' : 'principal'}
          aria-label={tituloDeLaPantalla}
          onDragOver={(evento) => {
            evento.preventDefault();
            setSoltando(true);
          }}
          onDragLeave={() => setSoltando(false)}
          onDrop={(evento) => void alSoltar(evento)}
        >
          {error !== null ? (
            <p class="aviso" role="alert">
              {error}
            </p>
          ) : null}
          {aviso !== null ? <p class="nota" role="status">{aviso}</p> : null}

          {enCarpeta && !enEspacio ? (
            <div class="acciones">
              <button type="button" onClick={() => entradaCarpeta.current?.click()}>
                <span class="icono">
                  <Icono tipo="subir" />
                </span>{' '}
                Subir una carpeta
              </button>
              {elegidosAhora.length > 0 ? (
                <>
                  {elegidosAhora.length === 1 ? (
                    <button type="button" onClick={() => setDialogo({ clase: 'renombrar', elemento: elegidosAhora[0] as Elemento })}>
                      Renombrar
                    </button>
                  ) : null}
                  <button type="button" onClick={() => setDialogo({ clase: 'mover', elementos: elegidosAhora })}>
                    Mover
                  </button>
                  <button type="button" onClick={() => setDialogo({ clase: 'copiar', elementos: elegidosAhora })}>
                    Copiar
                  </button>
                  <button type="button" class="peligro" onClick={() => setDialogo({ clase: 'papelera', elementos: elegidosAhora })}>
                    <span class="icono">
                      <Icono tipo="papelera" />
                    </span>{' '}
                    A la papelera
                  </button>
                  <span class="pista">
                    {elegidosAhora.length} {elegidosAhora.length === 1 ? 'elegido' : 'elegidos'}
                  </span>
                </>
              ) : null}
              <span class="crece" />
              <button type="button" onClick={() => setCuadricula((antes) => !antes)} aria-pressed={cuadricula}>
                <span class="icono">
                  <Icono tipo={cuadricula ? 'lista' : 'cuadricula'} />
                </span>{' '}
                {cuadricula ? 'Lista' : 'Cuadrícula'}
              </button>
              <label for="orden">Ordenar por</label>
              <select
                id="orden"
                value={campo}
                onChange={(evento) => proponerOrden((evento.currentTarget as HTMLSelectElement).value as CampoDeOrden, sentido)}
              >
                <option value="nombre">nombre</option>
                <option value="fecha">fecha</option>
                <option value="tamano">tamaño</option>
              </select>
              <button type="button" onClick={() => proponerOrden(campo, sentido === 'asc' ? 'desc' : 'asc')} aria-label={sentido === 'asc' ? 'Al revés' : 'Del derecho'}>
                {sentido === 'asc' ? '↑' : '↓'}
              </button>
            </div>
          ) : null}

          {enEspacio ? (
            <VistaDeEspacio
              espacioId={espacioActual}
              espacio={espacios.find((e) => e.id === espacioActual) ?? null}
              ruta={vista.tipo === 'carpeta' ? vista.carpeta : vista.tipo === 'ruta' ? vista.ruta : ''}
            />
          ) : (
            contenido
          )}
        </main>
      </div>

      {dialogo?.clase === 'carpeta-nueva' ? <DialogoCarpeta alCerrar={() => setDialogo(null)} alCrear={(nombre) => void crearCarpeta(nombre)} /> : null}

      {dialogo?.clase === 'renombrar' ? (
        <DialogoNombre
          titulo="Renombrar"
          etiqueta="Nombre nuevo"
          inicial={dialogo.elemento.titulo}
          alCerrar={() => setDialogo(null)}
          alAceptar={(nombre) => void renombrar(dialogo.elemento, nombre)}
        />
      ) : null}

      {dialogo?.clase === 'mover' || dialogo?.clase === 'copiar' ? (
        <DialogoMoverCopiar
          clase={dialogo.clase}
          cuantos={dialogo.elementos.length}
          origen={carpetaActual}
          alCerrar={() => setDialogo(null)}
          alElegir={(destino) => void moverOCopiar(dialogo.elementos, destino, dialogo.clase as 'mover' | 'copiar')}
        />
      ) : null}

      {dialogo?.clase === 'papelera' ? (
        <Dialogo alCerrar={() => setDialogo(null)} titulo="A la papelera">
          <p>
            {dialogo.elementos.length === 1 ? (
              <>
                «{dialogo.elementos[0]?.titulo}» se va a la papelera. Se puede recuperar durante 30 días, con su mismo
                ID.
              </>
            ) : (
              <>
                {dialogo.elementos.length} elementos se van a la papelera. Se pueden recuperar durante 30 días, con su
                mismo ID.
              </>
            )}
          </p>
          <div class="botones">
            <button type="button" onClick={() => setDialogo(null)}>
              Cancelar
            </button>
            <button type="button" class="peligro" onClick={() => void aLaPapelera(dialogo.elementos)}>
              A la papelera
            </button>
          </div>
        </Dialogo>
      ) : null}

      {dialogo?.clase === 'vaciar' ? (
        <Dialogo alCerrar={() => setDialogo(null)} titulo="Vaciar la papelera">
          <p>
            Se {dialogo.cuantos === 1 ? 'borrará definitivamente el elemento que hay' : `borrarán definitivamente los ${dialogo.cuantos} elementos que hay`} en la
            papelera, con sus copias. Después no se {dialogo.cuantos === 1 ? 'podrá' : 'podrán'} recuperar.
          </p>
          <div class="botones">
            <button type="button" onClick={() => setDialogo(null)}>
              Cancelar
            </button>
            <button type="button" class="peligro" onClick={() => void vaciar()}>
              Vaciar la papelera
            </button>
          </div>
        </Dialogo>
      ) : null}

      {dialogo?.clase === 'compartir' ? (
        <DialogoCompartir
          documento={dialogo.documento}
          alCerrar={() => setDialogo(null)}
          alCrear={(caduca, usos) => compartir(dialogo.documento, caduca, usos)}
          enlaces={datos.clase === 'archivo' ? datos.enlaces : []}
          alRevocar={(id) => void revocar(id)}
        />
      ) : null}

      <BarraDeSubidas tareas={subidas} alCancelar={cancelarSubida} alCerrar={() => setSubidas([])} />
      <p class="oculto-visual" role="status" aria-live="polite">
        {error ?? aviso ?? ''}
      </p>
      <span class="oculto-visual">{tituloDeLaPantalla}</span>
    </div>
  );
}

// --- los diálogos con su propia forma ------------------------------------------------------------------------

/** La carpeta nueva: solo el nombre (la carpeta es la que se está viendo). */
export function DialogoCarpeta({ alCerrar, alCrear }: { alCerrar: () => void; alCrear: (nombre: string) => void }) {
  const [nombre, setNombre] = useState('');
  return (
    <Dialogo alCerrar={alCerrar} titulo="Carpeta nueva">
      <form
        onSubmit={(evento) => {
          evento.preventDefault();
          alCrear(nombre);
        }}
      >
        <label for="nombre-carpeta">Nombre</label>
        <input id="nombre-carpeta" type="text" value={nombre} onInput={(evento) => setNombre((evento.currentTarget as HTMLInputElement).value)} required />
        <div class="botones">
          <button type="button" onClick={alCerrar}>
            Cancelar
          </button>
          <button type="submit" class="boton-principal" disabled={nombre.trim() === ''}>
            Crear
          </button>
        </div>
      </form>
    </Dialogo>
  );
}

/** Un diálogo que solo pide un nombre (renombrar). */
export function DialogoNombre({
  titulo,
  etiqueta,
  inicial,
  alCerrar,
  alAceptar,
  textoAceptar = 'Guardar',
}: {
  titulo: string;
  etiqueta: string;
  inicial: string;
  alCerrar: () => void;
  alAceptar: (nombre: string) => void;
  textoAceptar?: string;
}) {
  const [nombre, setNombre] = useState(inicial);
  return (
    <Dialogo alCerrar={alCerrar} titulo={titulo}>
      <form
        onSubmit={(evento) => {
          evento.preventDefault();
          alAceptar(nombre);
        }}
      >
        <label for="nombre-nuevo">{etiqueta}</label>
        <input id="nombre-nuevo" type="text" value={nombre} onInput={(evento) => setNombre((evento.currentTarget as HTMLInputElement).value)} required />
        <div class="botones">
          <button type="button" onClick={alCerrar}>
            Cancelar
          </button>
          <button type="submit" class="boton-principal" disabled={nombre.trim() === ''}>
            {textoAceptar}
          </button>
        </div>
      </form>
    </Dialogo>
  );
}

/**
 * El diálogo de mover o copiar: se navega por las carpetas y se elige la de destino. La carpeta en la que ya están no
 * se ofrece (mover al mismo sitio no hace nada, y mover es estricto con lo que ya existe).
 */
export function DialogoMoverCopiar({
  clase,
  cuantos,
  origen,
  alCerrar,
  alElegir,
}: {
  clase: 'mover' | 'copiar';
  cuantos: number;
  origen: string;
  alCerrar: () => void;
  alElegir: (destino: string) => void;
}) {
  const [destino, setDestino] = useState('');
  const [carpetas, setCarpetas] = useState<Elemento[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    listarCarpeta(destino)
      .then((listado) => {
        if (!vivo) return;
        setCarpetas(listado.elementos.filter((elemento) => elemento.tipo === 'carpeta'));
        setError(null);
      })
      .catch((fallo) => {
        if (vivo) setError(mensajeDe(fallo));
      });
    return () => {
      vivo = false;
    };
  }, [destino]);

  return (
    <Dialogo alCerrar={alCerrar} titulo={clase === 'mover' ? `Mover ${cuantos === 1 ? '1 elemento' : `${cuantos} elementos`}` : `Copiar ${cuantos === 1 ? '1 elemento' : `${cuantos} elementos`}`}>
      <p class="pista">Elige la carpeta de destino.</p>
      <nav class="migas" aria-label="Carpeta de destino">
        <ol>
          <li>
            <button type="button" onClick={() => setDestino('')}>
              Mi unidad
            </button>
          </li>
          {destino
            .split('/')
            .filter(Boolean)
            .map((trozo, indice, trozos) => {
              const camino = trozos.slice(0, indice + 1).join('/');
              return (
                <li>
                  <span class="separador-miga" aria-hidden="true">
                    ›
                  </span>
                  <button type="button" onClick={() => setDestino(camino)}>
                    {trozo}
                  </button>
                </li>
              );
            })}
        </ol>
      </nav>
      {error !== null ? <p class="aviso">{error}</p> : null}
      <div class="eleccion-carpeta">
        {carpetas === null ? (
          <p class="pista">Mirando…</p>
        ) : carpetas.length === 0 ? (
          <p class="pista">Aquí no hay carpetas dentro.</p>
        ) : (
          <ul>
            {carpetas.map((carpeta) => (
              <li key={carpeta.ruta}>
                <button type="button" onClick={() => setDestino(carpeta.ruta)}>
                  <span class="icono">
                    <Icono tipo="carpeta" />
                  </span>
                  {carpeta.titulo}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div class="botones">
        <button type="button" onClick={alCerrar}>
          Cancelar
        </button>
        <button type="button" class="boton-principal" disabled={destino === origen} onClick={() => alElegir(destino)}>
          {clase === 'mover' ? 'Mover aquí' : 'Copiar aquí'}
        </button>
      </div>
    </Dialogo>
  );
}

/** Compartir: un enlace con caducidad y usos, y los que ya tiene el archivo, para revocarlos. */
export function DialogoCompartir({
  documento,
  enlaces,
  alCerrar,
  alCrear,
  alRevocar,
}: {
  documento: Documento;
  enlaces: Enlace[];
  alCerrar: () => void;
  alCrear: (caduca: number, usos: number) => Promise<Enlace | null>;
  alRevocar: (id: string) => void;
}) {
  const [caduca, setCaduca] = useState(7 * 24 * 3600);
  const [usos, setUsos] = useState(1);
  const [creado, setCreado] = useState<Enlace | null>(null);
  const [trabajando, setTrabajando] = useState(false);

  const crear = async (): Promise<void> => {
    setTrabajando(true);
    const enlace = await alCrear(caduca, usos);
    setTrabajando(false);
    if (enlace) setCreado(enlace);
  };

  return (
    <Dialogo alCerrar={alCerrar} titulo={`Compartir «${documento.titulo}»`}>
      <div class="fila">
        <label for="caduca">Caduca</label>
        <select id="caduca" value={caduca} onChange={(evento) => setCaduca(Number((evento.currentTarget as HTMLSelectElement).value))}>
          <option value={3600}>en una hora</option>
          <option value={24 * 3600}>en un día</option>
          <option value={7 * 24 * 3600}>en 7 días</option>
          <option value={30 * 24 * 3600}>en 30 días</option>
        </select>
      </div>
      <label for="usos">Descargas</label>
      <select id="usos" value={usos} onChange={(evento) => setUsos(Number((evento.currentTarget as HTMLSelectElement).value))}>
        <option value={1}>una sola vez</option>
        <option value={5}>5 veces</option>
        <option value={100}>100 veces</option>
        <option value={1000}>1000 veces</option>
      </select>
      <div class="botones">
        <button type="button" onClick={alCerrar}>
          Cerrar
        </button>
        <button type="button" class="boton-principal" onClick={() => void crear()} disabled={trabajando}>
          Crear el enlace
        </button>
      </div>

      {creado?.url ? (
        <div class="enlace-copiado">
          <input type="text" readOnly value={creado.url} aria-label="El enlace para compartir" onFocus={(evento) => (evento.currentTarget as HTMLInputElement).select()} />
          <BotonCopiar texto={creado.url} que="el enlace" />
        </div>
      ) : null}

      <h2>Enlaces de este archivo</h2>
      {enlaces.length === 0 ? (
        <p class="pista">Ninguno todavía.</p>
      ) : (
        <ul>
          {enlaces.map((enlace) => (
            <li key={enlace.id}>
              {enlace.usos_hechos} de {enlace.usos} usos · hasta el {formatearFecha(enlace.caduca)}{' '}
              {enlace.vivo || enlace.revocado === null ? (
                <button type="button" onClick={() => alRevocar(enlace.id)}>
                  Revocar
                </button>
              ) : (
                <span class="pista">{enlace.revocado !== null ? 'revocado' : 'ya no vale'}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialogo>
  );
}

/** Se exporta para las pruebas: el resultado de recorrer una carpeta de un arrastre, con sus rutas. */
export { leerEntrada as recorrerEntradaDeArrastre, parejasDelInput as parejasDelInputDeArchivos };
export type { Resultado };
