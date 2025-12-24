const express = require("express");
const crypto = require("crypto");
const axios = require("axios");
const db = require("./db");
const app = express();
const port = 3001;



function formatDate(date) {
    const pad = n => n.toString().padStart(2, "0");
    return (
        date.getFullYear().toString() +
        pad(date.getMonth() + 1) +
        pad(date.getDate()) +
        pad(date.getHours()) +
        pad(date.getMinutes()) +
        pad(date.getSeconds())
    );
}


app.use(express.json());

const { VNPay, ignoreLogger, ProductCode, dateFormat } = require("vnpay");


app.get("/api/plans", async (req, res) => {
    try {
        const [rows] = await db.query("SELECT * FROM subscription_plans");
        res.json({ status: "success", plans: rows });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Server error" });
    }
});

app.post("/api/create-qr", async (req, res) => {
    try {
        const { user_id, plan_id } = req.body;

        if (!user_id || !plan_id) {
            return res.status(400).json({ error: "Missing user_id or plan_id" });
        }

        const [[plan]] = await db.query("SELECT * FROM subscription_plans WHERE id = ?", [plan_id]);
        if (!plan) return res.status(404).json({ error: "Plan not found" });

        const amount = plan.price * 100;
        const txnRef = Date.now().toString();

        const createDate = formatDate(new Date());

        await db.query(
            `INSERT INTO transactions 
            (id, user_id, plan_id, plan_name, amount, status, payment_method, transaction_date)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                txnRef,
                user_id,
                plan_id,
                plan.name,
                plan.price,
                "pending",
                "VNPay",
                createDate
            ]
        );

        console.log("TRANSACTION DATE SAVED IN DB:", createDate);

        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);

        const vnpay = new VNPay({
            tmnCode: "F7OIWXUC",
            secureSecret: "3HPJ0FZBXRROEKVYUTXGRQVDAZKIJ44K",
            vnpayHost: "https://sandbox.vnpayment.vn",
            testMode: true,
            hashAlgorithm: "SHA512",
            loggerFn: ignoreLogger,
        });

        const vnpayUrl = await vnpay.buildPaymentUrl({
            vnp_Amount: amount/100,
            vnp_IpAddr: req.ip,
            vnp_TxnRef: txnRef,
            vnp_OrderInfo: `user=${user_id}&plan=${plan_id}`,
            vnp_CreateDate: createDate,
            vnp_ExpireDate: dateFormat(tomorrow),
            vnp_OrderType: ProductCode.Other,
            vnp_ReturnUrl: "http://localhost:3001/return-vnpay",
            vnp_Locale: "vn",
        });

        res.status(201).json({ paymentUrl: vnpayUrl });

    } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Server error" });
    }
});

app.post("/api/confirm-payment", async (req, res) => {
    try {
        console.log("CONFIRM PAY BODY:", req.body);

        const { txn_ref, user_id, plan_id } = req.body;

        if (!txn_ref || !user_id || !plan_id) {
            return res.status(400).json({ error: "Missing params" });
        }



        const [planRows] = await db.query(
            "SELECT duration_days FROM subscription_plans WHERE id = ?",
            [plan_id]
        );

        if (planRows.length === 0) {
            return res.status(404).json({ error: "Plan not found" });
        }

        const durationDays = planRows[0].duration_days;



        const createDate = formatDate(new Date());

        
        await db.query(
            `UPDATE transactions 
             SET status = 'completed', transaction_date = ${createDate} 
             WHERE id = ?`,
            [txn_ref]
        );


        await db.query(
            `
            INSERT INTO user_subscriptions (
                user_id, 
                subscription_plan_id, 
                duration_days,
                status,
                payment_status,
                payment_gateway
            )
            VALUES (?, ?, ?, 'active', 'completed', 'vnpay')

            ON DUPLICATE KEY UPDATE 
                duration_days = VALUES(duration_days),
                status = 'active',
                payment_status = 'completed',
                updated_at = NOW()
            `,
            [user_id, plan_id, durationDays]
        );


        return res.status(200).json({
            success: true,
            message: "Payment confirmed",
            duration_days: durationDays
        });

    } catch (err) {
        console.error("CONFIRM ERROR:", err);
        return res.status(500).json({ error: "Server error" });
    }
});


app.listen(port, () => {
    console.log(`Server running on port ${port}`);
});
