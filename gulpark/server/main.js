const http = require("http");
const express = require("express");
const cors = require("cors");
const { buildMpesaRouter } = require("./servers/mpesa");

const SERVER_PORT = Number(process.env.PORT) || 3000;

const app = express();

app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
app.use(express.json());

app.get("/", (req, res) => res.json({ ok: true }));
app.use("/api/mpesa", buildMpesaRouter());

const server = http.createServer(app);
server.listen(SERVER_PORT, () => {
  console.log(`Server started on port ${SERVER_PORT}`);
});