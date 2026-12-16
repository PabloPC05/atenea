# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# El guion de la prueba de NixOS en máquina virtual (`flake.nix` de esta carpeta): la suite entera, con los paquetes reales
# de las cuatro piezas, arrancada por el módulo de `instalacion/nix/modulo.nix`.
#
# Comprueba: usuarios y permisos de las carpetas, que cada servicio corre con su usuario, que solo escuchan en 127.0.0.1,
# las credenciales de systemd (una clave por app, ninguna en el entorno ni en el registro), que la puerta firma con la
# clave de cada app y cada app solo acepta la suya, las rutas públicas, lo que la puerta no deja pasar, y que todo
# sigue ahí tras reiniciar los servicios y tras reiniciar la máquina. Y, en otra máquina sin claves, que systemd se niega
# a arrancar y lo dice.

import hashlib
import hmac
import json

PIEZAS = ["puerta", "correo", "archivos", "memoria"]
APPS = ["correo", "archivos", "memoria"]
DATOS = {
    "puerta": "/var/lib/atenea-puerta",
    "correo": "/var/lib/atenea-correo",
    "archivos": "/var/lib/atenea-archivos",
    "memoria": "/var/lib/cli-memoria",
}
PUERTOS = {"puerta": 8790, "correo": 8791, "archivos": 8792, "memoria": 8781}
# Lo que cada app ve cuando la puerta le quita el prefijo (y lo que firma la puerta).
RUTA_DE_PRUEBA = {"correo": "/cuentas", "archivos": "/buscar?q=hola", "memoria": "/buscar?q=hola"}
CLAVE_DEL_AGENTE = "clave-del-agente-de-prueba-0123456789abcdef"

servidor.start()


def pedir(metodo, ruta, clave=None, cuerpo=None, cabeceras=None, puerto=PUERTOS["puerta"], tipo="application/json"):
    """Una petición con curl desde dentro de la máquina: devuelve (código, texto)."""
    orden = f"curl -s -S --path-as-is -o /tmp/cuerpo -w '%{{http_code}}' -X {metodo} "
    if clave:
        orden += f"-H 'Authorization: Bearer {clave}' "
    for nombre, valor in (cabeceras or {}).items():
        orden += f"-H '{nombre}: {valor}' "
    if cuerpo is not None:
        servidor.succeed(f"cat > /tmp/entrada <<'FIN'\n{cuerpo}\nFIN")
        # El cuerpo exacto, sin el salto de línea del documento.
        servidor.succeed("truncate -s -1 /tmp/entrada")
        orden += f"-H 'Content-Type: {tipo}' --data-binary @/tmp/entrada "
    orden += f"'http://127.0.0.1:{puerto}{ruta}'"
    codigo = int(servidor.succeed(orden).strip())
    return codigo, servidor.succeed("cat /tmp/cuerpo")


def json_de(texto):
    return json.loads(texto)


def espera_todo():
    for pieza in PIEZAS:
        servidor.wait_for_unit(f"atenea-{pieza}.service")
    for pieza in PIEZAS:
        servidor.wait_for_open_port(PUERTOS[pieza])


def firmar(clave, metodo, ruta, sujeto, permisos, hora, cuerpo=b""):
    """La firma del contrato §4.4: HMAC-SHA256 de `<método>\\n<ruta>\\n<sujeto>\\n<permisos>\\n<hora>\\n<sha256 del cuerpo>`."""
    cadena = "\n".join([metodo, ruta, sujeto, permisos, str(hora), hashlib.sha256(cuerpo).hexdigest()])
    return hmac.new(clave.encode(), cadena.encode(), hashlib.sha256).hexdigest()


def a_la_app(app, clave):
    """Llama a la app **sin pasar por la puerta**, firmando como lo haría ella con la clave que se diga."""
    ruta = RUTA_DE_PRUEBA[app]
    hora = int(servidor.succeed("date +%s%3N").strip())
    firma = firmar(clave, "GET", ruta, "agente:prueba", "leer", hora)
    cabeceras = {
        "X-Atenea-Sujeto": "agente:prueba",
        "X-Atenea-Permisos": "leer",
        "X-Atenea-Hora": str(hora),
        "X-Atenea-Firma": firma,
    }
    return pedir("GET", ruta, cabeceras=cabeceras, puerto=PUERTOS[app])[0]


espera_todo()
clave_de = {app: servidor.succeed(f"cat /etc/atenea/clave-{app}").strip() for app in APPS}

with subtest("cada pieza corre con su usuario y su carpeta de datos es suya y solo suya"):
    for pieza in PIEZAS:
        usuario = f"atenea-{pieza}"
        servidor.succeed(f"id -u {usuario}")
        assert servidor.succeed(f"stat -c '%U:%G %a' {DATOS[pieza]}").strip() == f"{usuario}:{usuario} 700", (
            f"{DATOS[pieza]}: " + servidor.succeed(f"stat -c '%U:%G %a' {DATOS[pieza]}")
        )
        pid = servidor.succeed(f"systemctl show -p MainPID --value {usuario}.service").strip()
        assert pid != "0", f"{usuario} sin proceso"
        assert servidor.succeed(f"stat -c %U /proc/{pid}").strip() == usuario, f"{usuario} corre como otro usuario"
        # Ninguno es root ni lleva una sola capacidad.
        assert servidor.succeed(f"grep -E '^CapEff' /proc/{pid}/status").split()[1] == "0000000000000000"

with subtest("solo escuchan en 127.0.0.1"):
    sockets = servidor.succeed("ss -Hltn")
    for pieza in PIEZAS:
        lineas = [l for l in sockets.splitlines() if l.split()[3].endswith(f":{PUERTOS[pieza]}")]
        assert lineas, f"nadie escucha en {PUERTOS[pieza]}: {sockets}"
        for linea in lineas:
            assert linea.split()[3] == f"127.0.0.1:{PUERTOS[pieza]}", f"{pieza} escucha en {linea.split()[3]}"

with subtest("una clave por app, distintas, y por credencial de systemd"):
    huellas = {app: hashlib.sha256(clave_de[app].encode()).hexdigest() for app in APPS}
    assert len(set(huellas.values())) == 3, "las claves de las apps no son distintas"
    for pieza in PIEZAS:
        carpeta = f"/run/credentials/atenea-{pieza}.service"
        esperadas = sorted([f"clave-{a}" for a in APPS]) if pieza == "puerta" else [f"clave-{pieza}"]
        encontradas = sorted(servidor.succeed(f"ls {carpeta}").split())
        assert encontradas == esperadas, f"{pieza}: credenciales {encontradas}, esperadas {esperadas}"
        # systemd la deja de solo lectura (0550, para el usuario del servicio y su grupo) y sin nada para el resto.
        modo = servidor.succeed(f"stat -c %a {carpeta}").strip()
        assert modo.endswith("0") and modo[0] in "57", f"{pieza}: la carpeta de credenciales es {modo}"
        for archivo in servidor.succeed(f"ls {carpeta}").split():
            assert servidor.succeed(f"stat -c %a {carpeta}/{archivo}").strip() in ("400", "440"), f"{pieza}: {archivo} se puede leer de más"
    # La clave no está ni en el entorno de ningún proceso, ni en la configuración que se ve con systemctl, ni en el registro.
    for pieza in PIEZAS:
        pid = servidor.succeed(f"systemctl show -p MainPID --value atenea-{pieza}.service").strip()
        entorno = servidor.succeed(f"tr '\\0' '\\n' < /proc/{pid}/environ")
        unidad = servidor.succeed(f"systemctl show atenea-{pieza}.service")
        for app in APPS:
            assert clave_de[app] not in entorno, f"{pieza}: la clave de {app} está en su entorno"
            assert clave_de[app] not in unidad, f"{pieza}: la clave de {app} sale en `systemctl show`"
    registro = servidor.succeed("journalctl --no-pager -b")
    for app in APPS:
        assert clave_de[app] not in registro, f"la clave de {app} sale en el registro"
    # Y el puerta.json, que va al almacén (legible por todos), no lleva ninguna.
    puerta_json = servidor.succeed("cat $(systemctl show -p Environment --value atenea-puerta.service | tr ' ' '\\n' | sed -n 's/^ATENEA_CONFIG=//p')")
    for app in APPS:
        assert clave_de[app] not in puerta_json, f"el puerta.json lleva la clave de {app}"

with subtest("cada app solo acepta la firma con su clave"):
    for app in APPS:
        assert a_la_app(app, clave_de[app]) == 200, f"{app}: rechaza su propia clave"
        for otra in APPS:
            if otra != app:
                assert a_la_app(app, clave_de[otra]) == 401, f"{app}: acepta la clave de {otra}"
        assert a_la_app(app, "una-clave-cualquiera-que-no-es-de-nadie-0123456789") == 401
        # Sin firma, ni el 200 ni el contenido.
        assert pedir("GET", RUTA_DE_PRUEBA[app], puerto=PUERTOS[app])[0] == 401, f"{app}: contesta sin firma"

# Un agente para llamar a la puerta con su clave: se da de alta en la base de la puerta como lo haría el emparejamiento
# (que pide una passkey en el navegador y no se puede hacer aquí). Con la puerta parada, y como su usuario.
servidor.succeed("systemctl stop atenea-puerta.service")
servidor.succeed(
    "runuser -u atenea-puerta -- python3 - <<'FIN'\n"
    "import sqlite3, hashlib, time\n"
    f"huella = hashlib.sha256('{CLAVE_DEL_AGENTE}'.encode()).hexdigest()\n"
    "con = sqlite3.connect('/var/lib/atenea-puerta/puerta.sqlite')\n"
    "con.execute(\"INSERT INTO dispositivos (id, tipo, nombre, clave_sha256, permisos, creado_en) VALUES (?, ?, ?, ?, ?, ?)\","
    " ('agprueba0000001', 'agente', 'Agente de prueba', huella, 'leer,enviar,gestionar', int(time.time() * 1000)))\n"
    "con.commit()\n"
    "FIN"
)
servidor.succeed("systemctl start atenea-puerta.service")
servidor.wait_for_open_port(PUERTOS["puerta"])
agente = CLAVE_DEL_AGENTE

with subtest("la puerta firma a cada app con la suya: todo lo que cuelga de ella contesta"):
    codigo, texto = pedir("GET", "/api/v1/dispositivos/quien", clave=agente)
    assert codigo == 200 and json_de(texto)["sujeto"] == "agente:agprueba0000001", texto
    assert pedir("GET", "/salud")[0] == 200
    for app in APPS:
        codigo, texto = pedir("GET", f"/api/v1/{app}{RUTA_DE_PRUEBA[app]}", clave=agente)
        assert codigo == 200, f"{app} por la puerta: {codigo} {texto}"
    # La búsqueda de la puerta junta las de las tres: si una no firmara bien, saldría en `caidas`.
    codigo, texto = pedir("GET", "/api/v1/buscar?q=hola", clave=agente)
    assert codigo == 200 and json_de(texto)["caidas"] == [], texto

with subtest("las rutas públicas pasan sin sesión y llegan a la app; lo demás pide quién eres"):
    # Un enlace que no existe: el 404 con la forma del contrato lo pone la app de archivos (la firma de la puerta valió).
    codigo, texto = pedir("GET", "/api/v1/archivos/compartido/noexiste")
    assert codigo == 404 and json_de(texto)["error"]["codigo"] == "no_encontrado", f"{codigo} {texto}"
    codigo, _ = pedir("GET", "/archivos/compartido/noexiste")
    assert codigo == 404, "la ruta pública de la web de archivos no llega"
    codigo, _ = pedir("PUT", "/api/v1/archivos/compartido/noexiste", cuerpo="x", tipo="text/plain")
    assert codigo == 404, f"el PUT de un enlace de subida no llega a la app: {codigo}"
    # La vuelta del OAuth del correo la contesta la app, no la puerta (la puerta contestaría 401).
    codigo, texto = pedir("GET", "/api/v1/correo/oauth/volver?code=x&state=y")
    assert codigo != 401, f"la vuelta del OAuth se queda en la puerta: {codigo} {texto}"
    # Lo que no es público, sin credencial, es 401; y una cabecera X-Atenea-* del cliente no abre nada.
    for ruta in ["/api/v1/correo/cuentas", "/api/v1/archivos/archivos", "/api/v1/memoria/notas", "/api/v1/buscar?q=a"]:
        assert pedir("GET", ruta)[0] == 401, f"{ruta} sin sesión no da 401"
        assert pedir("GET", ruta, cabeceras={"X-Atenea-Sujeto": "agente:x", "X-Atenea-Permisos": "gestionar"})[0] == 401
    # La memoria no tiene nada público.
    assert pedir("GET", "/api/v1/memoria/salud")[0] in (401, 404)
    # Rutas raras, fuera (contrato §3).
    for ruta in ["/api/v1/archivos/compartido/a%2fb", "/api/v1/archivos/../memoria/notas", "/api/v1/archivos//x", "/api/v1/archivos/a%00b"]:
        assert pedir("GET", ruta, clave=agente)[0] == 400, f"{ruta} no da 400"

with subtest("se guardan datos en cada pieza"):
    codigo, texto = pedir("POST", "/api/v1/archivos/subir?carpeta=&nombre=hola.txt", clave=agente, cuerpo="hola desde la prueba", tipo="application/octet-stream")
    assert codigo in (200, 201), f"subir: {codigo} {texto}"
    id_archivo = json_de(texto).get("id")
    assert id_archivo and id_archivo.startswith("f_"), texto
    codigo, texto = pedir(
        "POST",
        "/api/v1/memoria/notas",
        clave=agente,
        cuerpo=json.dumps({"ruta": "proyectos/prueba.md", "contenido": "---\nname: prueba\ndescription: Una nota de la prueba\n---\n\n# Prueba\n\nUna nota de la prueba.\n", "motivo": "prueba", "confirmar_nueva": True}),
    )
    assert codigo == 201, f"nota: {codigo} {texto}"
    # El correo no tiene cuentas (nada contra servicios reales), pero su base ya está creada y es suya.
    servidor.succeed("find /var/lib/atenea-correo -maxdepth 2 -type f | grep -q .")
    servidor.succeed("test -z \"$(find /var/lib/atenea-correo /var/lib/atenea-archivos /var/lib/cli-memoria /var/lib/atenea-puerta ! -user atenea-correo ! -user atenea-archivos ! -user atenea-memoria ! -user atenea-puerta)\"")

with subtest("cada pieza solo es dueña de lo suyo"):
    for pieza in PIEZAS:
        usuario = f"atenea-{pieza}"
        ajenos = servidor.succeed(f"find {DATOS[pieza]} ! -user {usuario} -o ! -group {usuario}").strip()
        assert ajenos == "", f"{DATOS[pieza]} tiene cosas de otro: {ajenos}"
        # El grupo es el de la propia pieza (un solo usuario): Archivos pone 0660 a lo suyo a propósito. El mundo, nada.
        otros = servidor.succeed(f"find {DATOS[pieza]} -perm /o+rwx").strip()
        assert otros == "", f"{DATOS[pieza]}: el mundo puede tocar {otros}"


def estado_de_los_datos():
    """Lo que tiene que sobrevivir: el agente, el archivo subido y la nota."""
    codigo, texto = pedir("GET", "/api/v1/dispositivos/quien", clave=agente)
    assert codigo == 200, f"el agente ya no entra: {codigo} {texto}"
    codigo, texto = pedir("GET", f"/api/v1/archivos/leer?id={id_archivo}", clave=agente)
    assert codigo == 200 and "hola desde la prueba" in texto, f"el archivo no está: {codigo} {texto}"
    codigo, texto = pedir("GET", "/api/v1/memoria/notas/proyectos/prueba.md", clave=agente)
    assert codigo == 200 and "Una nota de la prueba." in texto, f"la nota no está: {codigo} {texto}"
    codigo, texto = pedir("GET", "/api/v1/archivos/ruta?id=" + id_archivo, clave=agente)
    assert codigo == 200, f"el id del archivo no resuelve: {codigo} {texto}"
    return servidor.succeed("find /var/lib/atenea-correo -type f -name '*.sqlite*' | sort | xargs sha256sum 2>/dev/null | wc -l").strip()


antes = estado_de_los_datos()

with subtest("reiniciar los servicios no pierde nada"):
    servidor.succeed("systemctl restart atenea-puerta.service atenea-correo.service atenea-archivos.service atenea-memoria.service")
    espera_todo()
    estado_de_los_datos()
    # La firma de antes ya no vale (la puerta firma de nuevo con su hora) pero la de ahora sí, con las mismas claves.
    for app in APPS:
        assert a_la_app(app, clave_de[app]) == 200

with subtest("reiniciar la máquina no pierde nada"):
    servidor.shutdown()
    servidor.start()
    servidor.wait_for_unit("multi-user.target")
    espera_todo()
    estado_de_los_datos()
    for pieza in PIEZAS:
        assert servidor.succeed(f"stat -c '%U:%G %a' {DATOS[pieza]}").strip() == f"atenea-{pieza}:atenea-{pieza} 700"
    codigo, texto = pedir("GET", "/api/v1/buscar?q=hola", clave=agente)
    assert codigo == 200 and json_de(texto)["caidas"] == [], texto

with subtest("una clave cambiada en la puerta y no en la app: la app se niega"):
    # Rotar solo la clave de los archivos y reiniciar solo la app: la puerta (con la vieja) ya no entra, el resto sí.
    # (`/etc/atenea/clave-archivos` es un enlace al almacén: se cambia por un archivo normal, como haría quien la rota a mano.)
    servidor.succeed("rm /etc/atenea/clave-archivos && echo 'clave-nueva-y-distinta-de-los-archivos-0123456789ab' > /etc/atenea/clave-archivos && chmod 0400 /etc/atenea/clave-archivos")
    servidor.succeed("systemctl restart atenea-archivos.service")
    servidor.wait_for_open_port(PUERTOS["archivos"])
    codigo, _ = pedir("GET", "/api/v1/archivos/buscar?q=hola", clave=agente)
    assert codigo in (401, 502, 503), f"la puerta sigue entrando en archivos con la clave vieja: {codigo}"
    assert pedir("GET", "/api/v1/memoria/buscar?q=hola", clave=agente)[0] == 200, "una clave rota no puede romper otra app"
    # Y al reiniciar también la puerta, que lee las suyas al arrancar, vuelve a casar.
    servidor.succeed("systemctl restart atenea-puerta.service")
    servidor.wait_for_open_port(PUERTOS["puerta"])
    assert pedir("GET", "/api/v1/archivos/buscar?q=hola", clave=agente)[0] == 200

with subtest("sin las claves, systemd se niega a arrancar cada pieza y dice por qué"):
    sinclaves.start()
    sinclaves.wait_for_unit("multi-user.target")
    # systemd no dice cuál falta («No such file or directory»), pero sí que es de las credenciales: 243/CREDENTIALS.
    for pieza in PIEZAS:
        sinclaves.wait_until_succeeds(f"journalctl -u atenea-{pieza}.service --no-pager | grep -q 'status=243/CREDENTIALS'")
    sinclaves.fail("ss -Hltn | grep -E ':(8790|8791|8792|8781) '")
