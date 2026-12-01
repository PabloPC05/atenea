// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/**
 * Un codificador de QR pequeño, para el código de emparejamiento (§4.2).
 *
 * Se escribe a mano, sin dependencias, y solo hace lo que la puerta necesita: modo byte, nivel de corrección
 * M, versiones 1 a 8 (hasta 106 bytes de datos). Para un enlace `atenea://emparejar?...` sobra.
 *
 * No se copia código de ninguna librería: esto sale de la norma ISO/IEC 18004. Las pruebas comparan la
 * matriz con la de una implementación independiente (`qrcode`), para no fiarse de la memoria.
 */

export type MatrizQR = {
  /** Lado de la matriz en módulos (sin la zona de silencio). */
  tamano: number;
  version: number;
  /** Máscara elegida (0-7). */
  mascara: number;
  /** `modulos[fila][columna]`: `true` es un módulo oscuro. */
  modulos: boolean[][];
};

type Estructura = {
  /** Codewords de corrección por bloque. */
  ecPorBloque: number;
  /** Tamaño de cada bloque de datos, en orden. */
  bloques: number[];
};

/**
 * Estructura de bloques para el nivel M (ISO/IEC 18004, tabla 9), versiones 1 a 8.
 * `bloques` es el tamaño de datos de cada bloque, en orden.
 */
const ESTRUCTURA_M: Record<number, Estructura> = {
  1: { ecPorBloque: 10, bloques: [16] },
  2: { ecPorBloque: 16, bloques: [28] },
  3: { ecPorBloque: 26, bloques: [44] },
  4: { ecPorBloque: 18, bloques: [32, 32] },
  5: { ecPorBloque: 24, bloques: [43, 43] },
  6: { ecPorBloque: 16, bloques: [27, 27, 27, 27] },
  7: { ecPorBloque: 18, bloques: [31, 31, 31, 31] },
  8: { ecPorBloque: 22, bloques: [38, 38, 39, 39] },
};

/** Centro de los patrones de alineación, versiones 1 a 8. */
const ALINEACION: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
};

const VERSION_MINIMA = 1;
const VERSION_MAXIMA = 8;

// --- GF(256), con el polinomio primitivo 0x11d -------------------------------------------------

const TABLA_EXP = new Uint8Array(512);
const TABLA_LOG = new Uint8Array(256);

{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    TABLA_EXP[i] = x;
    TABLA_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) TABLA_EXP[i] = TABLA_EXP[i - 255] as number;
}

function multiplicar(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return TABLA_EXP[((TABLA_LOG[a] as number) + (TABLA_LOG[b] as number)) % 255] as number;
}

/** El polinomio generador de Reed-Solomon con `grado` coeficientes de corrección. */
function generador(grado: number): number[] {
  let polinomio = [1];
  for (let i = 0; i < grado; i += 1) {
    const siguiente = new Array<number>(polinomio.length + 1).fill(0);
    for (let j = 0; j < polinomio.length; j += 1) {
      siguiente[j] = (siguiente[j] as number) ^ (polinomio[j] as number);
      siguiente[j + 1] = (siguiente[j + 1] as number) ^ multiplicar(polinomio[j] as number, TABLA_EXP[i] as number);
    }
    polinomio = siguiente;
  }
  return polinomio;
}

function codigosDeCorreccion(datos: number[], cantidad: number): number[] {
  const polinomio = generador(cantidad);
  const resto = new Array<number>(cantidad).fill(0);
  for (const byte of datos) {
    const factor = byte ^ (resto.shift() as number);
    resto.push(0);
    for (let i = 0; i < cantidad; i += 1) {
      resto[i] = (resto[i] as number) ^ multiplicar(polinomio[i + 1] as number, factor);
    }
  }
  return resto;
}

// --- Bits y codewords -------------------------------------------------------------------------

class EscritorDeBits {
  private readonly bits: number[] = [];

  escribir(valor: number, cantidad: number): void {
    for (let i = cantidad - 1; i >= 0; i -= 1) this.bits.push((valor >>> i) & 1);
  }

  get longitud(): number {
    return this.bits.length;
  }

  aCodewords(): number[] {
    const salida: number[] = [];
    for (let i = 0; i < this.bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j += 1) byte = (byte << 1) | (this.bits[i + j] ?? 0);
      salida.push(byte);
    }
    return salida;
  }
}

function codewordsDeDatos(texto: string, version: number, estructura: Estructura): number[] {
  const datos = Buffer.from(texto, 'utf8');
  const totalDatos = estructura.bloques.reduce((suma, n) => suma + n, 0);
  const bitsCuenta = version <= 9 ? 8 : 16;
  const capacidadBits = totalDatos * 8;
  const necesarios = 4 + bitsCuenta + datos.length * 8;
  if (necesarios > capacidadBits) {
    throw new Error(
      `El texto no cabe en un QR de la versión ${version}: hacen falta ${Math.ceil(necesarios / 8)} bytes y caben ${totalDatos}.`,
    );
  }

  const escritor = new EscritorDeBits();
  escritor.escribir(0b0100, 4); // modo byte
  escritor.escribir(datos.length, bitsCuenta);
  for (const byte of datos) escritor.escribir(byte, 8);
  // Terminador: hasta cuatro ceros, y luego ceros hasta completar el byte.
  const restantes = capacidadBits - escritor.longitud;
  escritor.escribir(0, Math.min(4, restantes));
  while (escritor.longitud % 8 !== 0) escritor.escribir(0, 1);

  const codewords = escritor.aCodewords();
  let relleno = 0;
  while (codewords.length < totalDatos) {
    codewords.push(relleno % 2 === 0 ? 0xec : 0x11);
    relleno += 1;
  }
  return codewords;
}

/** Reparte los datos en bloques, calcula la corrección y entrelaza, como pide la norma. */
function codewordsEntrelazados(datos: number[], estructura: Estructura): number[] {
  const bloquesDatos: number[][] = [];
  let posicion = 0;
  for (const tamano of estructura.bloques) {
    bloquesDatos.push(datos.slice(posicion, posicion + tamano));
    posicion += tamano;
  }
  const bloquesCorreccion = bloquesDatos.map((bloque) => codigosDeCorreccion(bloque, estructura.ecPorBloque));

  const salida: number[] = [];
  const maximoDatos = Math.max(...bloquesDatos.map((bloque) => bloque.length));
  for (let i = 0; i < maximoDatos; i += 1) {
    for (const bloque of bloquesDatos) {
      const byte = bloque[i];
      if (byte !== undefined) salida.push(byte);
    }
  }
  for (let i = 0; i < estructura.ecPorBloque; i += 1) {
    for (const bloque of bloquesCorreccion) {
      const byte = bloque[i];
      if (byte !== undefined) salida.push(byte);
    }
  }
  return salida;
}

// --- Patrones ---------------------------------------------------------------------------------

function versionQueCabe(bytes: number): number {
  for (let version = VERSION_MINIMA; version <= VERSION_MAXIMA; version += 1) {
    const estructura = ESTRUCTURA_M[version] as Estructura;
    const total = estructura.bloques.reduce((suma, n) => suma + n, 0);
    const bitsCuenta = version <= 9 ? 8 : 16;
    if (4 + bitsCuenta + bytes * 8 <= total * 8) return version;
  }
  throw new Error(`Un QR de nivel M solo llega a ${VERSION_MAXIMA} versiones; este texto es demasiado largo.`);
}

function bitsDeFormato(mascara: number): number {
  // Nivel M = 00; los tres bits de la máscara van detrás.
  const datos = mascara; // (0b00 << 3) | mascara
  let resto = datos << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((resto >>> i) & 1) resto ^= 0b10100110111 << (i - 10);
  }
  return ((datos << 10) | resto) ^ 0b101010000010010;
}

function bitsDeVersion(version: number): number {
  let resto = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((resto >>> i) & 1) resto ^= 0b1111100100101 << (i - 12);
  }
  return (version << 12) | resto;
}

type Lienzo = {
  tamano: number;
  modulos: boolean[][];
  reservado: boolean[][];
};

function crearLienzo(version: number): Lienzo {
  const tamano = 17 + version * 4;
  const modulos: boolean[][] = [];
  const reservado: boolean[][] = [];
  for (let fila = 0; fila < tamano; fila += 1) {
    modulos.push(new Array<boolean>(tamano).fill(false));
    reservado.push(new Array<boolean>(tamano).fill(false));
  }

  const marcar = (fila: number, columna: number, oscuro: boolean): void => {
    (modulos[fila] as boolean[])[columna] = oscuro;
    (reservado[fila] as boolean[])[columna] = true;
  };

  // Buscadores y sus separadores.
  const buscador = (filaInicio: number, columnaInicio: number): void => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const fila = filaInicio + dy;
        const columna = columnaInicio + dx;
        if (fila < 0 || fila >= tamano || columna < 0 || columna >= tamano) continue;
        const dentro = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
        const anillo = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const nucleo = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        marcar(fila, columna, dentro && (anillo || nucleo));
      }
    }
  };
  buscador(0, 0);
  buscador(0, tamano - 7);
  buscador(tamano - 7, 0);

  // Tiempo.
  for (let i = 8; i < tamano - 8; i += 1) {
    marcar(6, i, i % 2 === 0);
    marcar(i, 6, i % 2 === 0);
  }

  // Alineación.
  const centros = ALINEACION[version] as number[];
  for (const filaCentro of centros) {
    for (const columnaCentro of centros) {
      const sobreBuscador =
        (filaCentro === 6 && columnaCentro === 6) ||
        (filaCentro === 6 && columnaCentro === tamano - 7) ||
        (filaCentro === tamano - 7 && columnaCentro === 6);
      if (sobreBuscador) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const anillo = Math.max(Math.abs(dy), Math.abs(dx)) !== 1;
          marcar(filaCentro + dy, columnaCentro + dx, anillo);
        }
      }
    }
  }

  // Reserva de la información de formato.
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      marcar(8, i, false);
      marcar(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    marcar(8, tamano - 1 - i, false);
    marcar(tamano - 1 - i, 8, false);
  }
  marcar(tamano - 8, 8, true); // el módulo oscuro de siempre

  // Reserva de la información de versión.
  if (version >= 7) {
    for (let i = 0; i < 6; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        marcar(tamano - 11 + j, i, false);
        marcar(i, tamano - 11 + j, false);
      }
    }
  }

  return { tamano, modulos, reservado };
}

function colocarDatos(lienzo: Lienzo, codewords: number[]): void {
  const { tamano, modulos, reservado } = lienzo;
  let indice = 0;
  const totalBits = codewords.length * 8;

  for (let derecha = tamano - 1; derecha >= 1; derecha -= 2) {
    if (derecha === 6) derecha = 5;
    for (let vertical = 0; vertical < tamano; vertical += 1) {
      for (let j = 0; j < 2; j += 1) {
        const columna = derecha - j;
        const haciaArriba = ((derecha + 1) & 2) === 0;
        const fila = haciaArriba ? tamano - 1 - vertical : vertical;
        if ((reservado[fila] as boolean[])[columna] === true) continue;
        if (indice >= totalBits) continue;
        const codeword = codewords[indice >>> 3] ?? 0;
        const bit = ((codeword >>> (7 - (indice & 7))) & 1) === 1;
        (modulos[fila] as boolean[])[columna] = bit;
        indice += 1;
      }
    }
  }
}

function aplicarMascara(lienzo: Lienzo, mascara: number): void {
  const { tamano, modulos, reservado } = lienzo;
  const condicion = (fila: number, columna: number): boolean => {
    switch (mascara) {
      case 0:
        return (fila + columna) % 2 === 0;
      case 1:
        return fila % 2 === 0;
      case 2:
        return columna % 3 === 0;
      case 3:
        return (fila + columna) % 3 === 0;
      case 4:
        return (Math.floor(fila / 2) + Math.floor(columna / 3)) % 2 === 0;
      case 5:
        return ((fila * columna) % 2) + ((fila * columna) % 3) === 0;
      case 6:
        return (((fila * columna) % 2) + ((fila * columna) % 3)) % 2 === 0;
      case 7:
        return (((fila + columna) % 2) + ((fila * columna) % 3)) % 2 === 0;
      default:
        return false;
    }
  };
  for (let fila = 0; fila < tamano; fila += 1) {
    for (let columna = 0; columna < tamano; columna += 1) {
      if ((reservado[fila] as boolean[])[columna] === true) continue;
      if (condicion(fila, columna)) {
        (modulos[fila] as boolean[])[columna] = !(modulos[fila] as boolean[])[columna];
      }
    }
  }
}

function escribirFormato(lienzo: Lienzo, mascara: number): void {
  const { tamano, modulos } = lienzo;
  const bits = bitsDeFormato(mascara);
  const bit = (indice: number): boolean => ((bits >>> indice) & 1) === 1;

  // Primera copia: la cadena de 15 bits empieza con el más alto en la fila 8 y sigue subiendo por la columna 8.
  for (let i = 0; i <= 5; i += 1) (modulos[8] as boolean[])[i] = bit(14 - i);
  (modulos[8] as boolean[])[7] = bit(8);
  (modulos[8] as boolean[])[8] = bit(7);
  (modulos[7] as boolean[])[8] = bit(6);
  for (let i = 0; i <= 5; i += 1) (modulos[i] as boolean[])[8] = bit(i);

  // Segunda copia: fila 8 por la derecha (los ocho primeros) y columna 8 por abajo (el resto).
  for (let i = 0; i < 8; i += 1) (modulos[8] as boolean[])[tamano - 1 - i] = bit(i);
  for (let i = 8; i < 15; i += 1) (modulos[tamano - 15 + i] as boolean[])[8] = bit(i);
  (modulos[tamano - 8] as boolean[])[8] = true;
}

function escribirVersion(lienzo: Lienzo, version: number): void {
  if (version < 7) return;
  const { tamano, modulos } = lienzo;
  const bits = bitsDeVersion(version);
  for (let i = 0; i < 18; i += 1) {
    const valor = ((bits >>> i) & 1) === 1;
    const a = tamano - 11 + (i % 3);
    const b = Math.floor(i / 3);
    (modulos[b] as boolean[])[a] = valor;
    (modulos[a] as boolean[])[b] = valor;
  }
}

const PATRON1 = [true, false, true, true, true, false, true, false, false, false, false];
const PATRON2 = [false, false, false, false, true, false, true, true, true, false, true];

function penalizacion(modulos: boolean[][], tamano: number): number {
  let total = 0;

  const lineas: boolean[][] = [];
  for (let fila = 0; fila < tamano; fila += 1) lineas.push(modulos[fila] as boolean[]);
  for (let columna = 0; columna < tamano; columna += 1) {
    const linea: boolean[] = [];
    for (let fila = 0; fila < tamano; fila += 1) linea.push((modulos[fila] as boolean[])[columna] as boolean);
    lineas.push(linea);
  }

  for (const linea of lineas) {
    // Regla 1: rachas de cinco o más del mismo color.
    let racha = 1;
    for (let i = 1; i <= linea.length; i += 1) {
      if (i < linea.length && linea[i] === linea[i - 1]) {
        racha += 1;
      } else {
        if (racha >= 5) total += 3 + (racha - 5);
        racha = 1;
      }
    }
    // Regla 3: el patrón que parece un buscador.
    for (let i = 0; i + 11 <= linea.length; i += 1) {
      let igual1 = true;
      let igual2 = true;
      for (let j = 0; j < 11; j += 1) {
        if (linea[i + j] !== PATRON1[j]) igual1 = false;
        if (linea[i + j] !== PATRON2[j]) igual2 = false;
      }
      if (igual1) total += 40;
      if (igual2) total += 40;
    }
  }

  // Regla 2: bloques de 2x2 del mismo color.
  for (let fila = 0; fila < tamano - 1; fila += 1) {
    for (let columna = 0; columna < tamano - 1; columna += 1) {
      const color = (modulos[fila] as boolean[])[columna];
      if (
        color === (modulos[fila] as boolean[])[columna + 1] &&
        color === (modulos[fila + 1] as boolean[])[columna] &&
        color === (modulos[fila + 1] as boolean[])[columna + 1]
      ) {
        total += 3;
      }
    }
  }

  // Regla 4: proporción de módulos oscuros, en escalones de un 5 %.
  // La norma no fija cómo se redondea el escalón; se cuenta como la implementación de referencia con la que
  // se comparan las matrices en las pruebas, para que la máscara elegida coincida con la suya.
  let oscuros = 0;
  for (const fila of modulos) for (const valor of fila) if (valor) oscuros += 1;
  const porcentaje = (oscuros * 100) / (tamano * tamano);
  total += Math.abs(Math.ceil(porcentaje / 5) - 10) * 10;

  return total;
}

/**
 * Codifica un texto como QR de nivel M. Si se le pasa `version`, la usa aunque el texto quepa en una menor
 * (lo usan las pruebas para comparar con otra implementación).
 */
export function codificarQR(texto: string, opciones: { version?: number; mascara?: number } = {}): MatrizQR {
  const bytes = Buffer.byteLength(texto, 'utf8');
  const version = opciones.version ?? versionQueCabe(bytes);
  const estructura = ESTRUCTURA_M[version];
  if (!estructura) throw new Error(`Versión de QR no soportada: ${version}`);

  const datos = codewordsDeDatos(texto, version, estructura);
  const codewords = codewordsEntrelazados(datos, estructura);

  let mejor: MatrizQR | undefined;
  let mejorCastigo = Number.POSITIVE_INFINITY;
  const mascaras = opciones.mascara !== undefined ? [opciones.mascara] : [0, 1, 2, 3, 4, 5, 6, 7];

  for (const mascara of mascaras) {
    const lienzo = crearLienzo(version);
    colocarDatos(lienzo, codewords);
    aplicarMascara(lienzo, mascara);
    escribirFormato(lienzo, mascara);
    escribirVersion(lienzo, version);
    const castigo = opciones.mascara !== undefined ? 0 : penalizacion(lienzo.modulos, lienzo.tamano);
    if (castigo < mejorCastigo) {
      mejorCastigo = castigo;
      mejor = {
        tamano: lienzo.tamano,
        version,
        mascara,
        modulos: lienzo.modulos.map((fila) => [...fila]),
      };
    }
  }

  return mejor as MatrizQR;
}

/** La matriz como una sola cadena de `0` y `1`, para compararla en las pruebas. */
export function matrizComoTexto(matriz: MatrizQR): string {
  return matriz.modulos.map((fila) => fila.map((valor) => (valor ? '1' : '0')).join('')).join('');
}
