const mysql = require("mysql2/promise");

const db = mysql.createPool({
    host: "127.0.0.1",
    user: "root",
    password: "dinh1806",
    database: "music_app",
    connectionLimit: 10
});

module.exports = db;
