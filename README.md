# Batalla naval en línea

Juego para dos personas, cada una desde su dispositivo. Sin cuentas ni dependencias: solo Node.js 18 o más.

Cada jugador coloca su flota (5, 4, 3, 3 y 2 casillas), se turnan para disparar a ciegas y gana quien hunda todos los barcos del otro. Opcionalmente, si aciertas, vuelves a tirar (racha). El servidor guarda las posiciones y no las revela hasta que termina la partida.

## Probarlo en tu computadora

1. Instala Node.js desde https://nodejs.org (versión 18 o más).
2. En esta carpeta ejecuta: `node server.js`
3. Abre http://localhost:3000 en dos pestañas y juega contra ti mismo.

## Publicarlo gratis en Render

1. Crea una cuenta en https://github.com y un repositorio nuevo. Con "Add file", "Upload files", sube `server.js`, `index.html`, `package.json` y `README.md`.
2. Crea una cuenta en https://render.com y elige "New", "Web Service". Conecta tu GitHub y selecciona el repositorio.
3. Configura:
   - Runtime: Node
   - Build Command: `npm install`
   - Start Command: `node server.js`
   - Instance Type: Free
4. Pulsa "Deploy". Cuando termine, Render te da una dirección como `https://batalla-naval-xxxx.onrender.com`.
5. Abre esa dirección, toca "Crear sala" y manda el enlace a tu rival. Entra con su nombre y listo.

## Cosas que conviene saber

- En el plan gratis, Render apaga el servidor tras 15 minutos sin visitas. La primera carga después de eso tarda cerca de un minuto. Abran la página un rato antes de jugar.
- Las salas viven en la memoria del servidor. Si Render lo reinicia, las partidas en curso se pierden. Una sala sin actividad se borra a las 3 horas.
- Si alguien cierra la página sin querer, puede volver con el mismo enlace y sigue en su lugar.
