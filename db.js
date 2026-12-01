import mysql from 'mysql2/promise';
const required=['DB_HOST','DB_USER','DB_NAME','DB_PASSWORD'];
for(const k of required) if(!process.env[k]) throw new Error(`${k} must be configured in GoDaddy Secrets`);
export const pool=mysql.createPool({
 host:process.env.DB_HOST,
 port:Number(process.env.DB_PORT||3306),
 user:process.env.DB_USER,
 password:process.env.DB_PASSWORD,
 database:process.env.DB_NAME,
 waitForConnections:true,
 connectionLimit:Number(process.env.DB_CONNECTION_LIMIT||10),
 queueLimit:0,
 charset:'utf8mb4'
});
