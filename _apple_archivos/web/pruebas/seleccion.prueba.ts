// La selección de la lista: un clic, con Mayúsculas, con ⌘/Ctrl y «elegir todo». Es lo que hace que la web se sienta
// como un explorador de verdad.

import { describe, expect, test } from 'vitest';

import { alClic, alMarcar, elegidos, estaElegida, SELECCION_VACIA, seleccionarTodo } from '../src/seleccion';

/** Cinco cosas en una carpeta, en el orden en que se ven. */
const lista = [{ ruta: 'a' }, { ruta: 'b' }, { ruta: 'c' }, { ruta: 'd' }, { ruta: 'e' }];

describe('un clic', () => {
  test('sin modificadores se queda con una y pone el ancla', () => {
    const seleccion = alClic(SELECCION_VACIA, 'c', lista);
    expect(seleccion.claves).toEqual(['c']);
    expect(seleccion.ancla).toBe('c');
  });

  test('con Mayúsculas entra el tramo desde el ancla, en el orden en que se ve', () => {
    const primero = alClic(SELECCION_VACIA, 'b', lista);
    const tramo = alClic(primero, 'd', lista, { mayusculas: true });
    expect(tramo.claves).toEqual(['b', 'c', 'd']);
    expect(tramo.ancla).toBe('b');

    // Y hacia atrás también.
    const haciaAtras = alClic(alClic(SELECCION_VACIA, 'd', lista), 'b', lista, { mayusculas: true });
    expect(haciaAtras.claves).toEqual(['b', 'c', 'd']);
  });

  test('con ⌘/Ctrl se suma o se quita, sin tocar lo demás', () => {
    const dos = alClic(alClic(SELECCION_VACIA, 'a', lista), 'c', lista, { control: true });
    expect(dos.claves).toEqual(['a', 'c']);

    const otraVez = alClic(dos, 'a', lista, { control: true });
    expect(otraVez.claves).toEqual(['c']);
  });

  test('con Mayúsculas sin ancla se queda con la pulsada', () => {
    const seleccion = alClic(SELECCION_VACIA, 'c', lista, { mayusculas: true });
    expect(seleccion.claves).toEqual(['c']);
  });

  test('una clave que no está en la lista no cambia nada', () => {
    const antes = alClic(SELECCION_VACIA, 'a', lista);
    expect(alClic(antes, 'zzz', lista)).toBe(antes);
  });
});

describe('la casilla de una fila', () => {
  test('marca y desmarca sin tocar las demás', () => {
    const conA = alMarcar(SELECCION_VACIA, 'a', true);
    const conC = alMarcar(conA, 'c', true);
    expect(conC.claves).toEqual(['a', 'c']);
    expect(alMarcar(conC, 'a', false).claves).toEqual(['c']);
  });
});

test('elegir todo deja el ancla en la última', () => {
  const todo = seleccionarTodo(lista);
  expect(todo.claves).toEqual(['a', 'b', 'c', 'd', 'e']);
  expect(todo.ancla).toBe('e');
});

test('lo elegido se devuelve en el orden en que se ve', () => {
  const seleccion = { claves: ['d', 'a'], ancla: 'd' };
  expect(elegidos(seleccion, lista).map((elemento) => elemento.ruta)).toEqual(['a', 'd']);
  expect(estaElegida(seleccion, 'd')).toBe(true);
  expect(estaElegida(seleccion, 'b')).toBe(false);
});
