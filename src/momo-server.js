const express = require("express");
const crypto = require("crypto");
const axios = require("axios");
const db = require("./db");

const app = express();
app.use(express.json());
const port = 3002;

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


// 1) API TẠO THANH TOÁN MOMO

app.post("/api/momo", async (req, res) => {
    try {
        const { user_id, plan_id } = req.body;

        if (!user_id || !plan_id) {
            return res.status(400).json({ error: "Missing params" });
        }

        const [[plan]] = await db.query(
            "SELECT * FROM subscription_plans WHERE id = ?",
            [plan_id]
        );

        if (!plan) return res.json({ error: "Plan not found" });


        const amount = Math.round(plan.price).toString();


        const partnerCode = "MOMO";
        const accessKey = "F8BBA842ECF85";
        const secretkey = "K951B6PE1waDMi640xX08PD3vg6EkVlz";

        const requestId = partnerCode + Date.now();
        const orderId = requestId;

        const orderInfo = `Premium plan ${plan_id} by user ${user_id}`;
        const redirectUrl = "https://b7a8745518cc.ngrok-free.app/momo-return";
        const ipnUrl = "https://b7a8745518cc.ngrok-free.app/momo-return";
        const requestType = "captureWallet";
        const extraData = "";


        const rawSignature =
            `accessKey=${accessKey}` +
            `&amount=${amount}` +
            `&extraData=${extraData}` +
            `&ipnUrl=${ipnUrl}` +
            `&orderId=${orderId}` +
            `&orderInfo=${orderInfo}` +
            `&partnerCode=${partnerCode}` +
            `&redirectUrl=${redirectUrl}` +
            `&requestId=${requestId}` +
            `&requestType=${requestType}`;

        const signature = crypto
            .createHmac("sha256", secretkey)
            .update(rawSignature)
            .digest("hex");

        const requestBody = {
            partnerCode,
            accessKey,
            requestId,
            amount,
            orderId,
            orderInfo,
            redirectUrl,
            ipnUrl,
            extraData,
            requestType,
            signature,
        };


        console.log("========== MOMO DEBUG ==========");
        console.log("RAW SIGNATURE:", rawSignature);
        console.log("REQUEST BODY:", requestBody);
        console.log("================================");

        const momoRes = await axios.post(
            "https://test-payment.momo.vn/v2/gateway/api/create",
            requestBody
        );

        return res.json({
            payUrl: momoRes.data.payUrl,
            orderId,
        });

    } catch (err) {
        console.log("MOMO ERROR:", err.response?.data || err);
        return res.status(500).json({ error: "MoMo failed" });
    }
});


// 2) THÀNH CÔNG
app.post("/api/confirm-momo", async (req, res) => {
    try {
        const { orderId, user_id, plan_id } = req.body;

        const [[plan]] = await db.query(
            "SELECT duration_days FROM subscription_plans WHERE id = ?",
            [plan_id]
        );

        // Cập nhật giao dịch
        await db.query(
            "UPDATE transactions SET status='completed', updated_at=NOW() WHERE id = ?",
            [orderId]
        );

        // Cập nhật premium user
        await db.query(
            `
            INSERT INTO user_subscriptions
            (user_id, subscription_plan_id, duration_days, status, payment_status, payment_gateway)
            VALUES (?, ?, ?, 'active', 'completed', 'momo')
            ON DUPLICATE KEY UPDATE
                duration_days = VALUES(duration_days),
                status = 'active',
                payment_status='completed',
                updated_at = NOW()
            `,
            [user_id, plan_id, plan.duration_days]
        );

        return res.json({
            success: true,
            duration_days: plan.duration_days,
        });

    } catch (err) {
        console.log("CONFIRM ERROR:", err);
        return res.status(500).json({ error: "Server error" });
    }
});

app.get("/momo-return", async (req, res) => {
    const orderId = req.query.orderId;
    const resultCode = req.query.resultCode;
    const rawInfo = req.query.orderInfo;

    console.log("MOMO RETURN:", req.query);

    if (resultCode === "0") {
        try {

            let user_id = null;
            let plan_id = null;

            if (rawInfo) {
                const plain = rawInfo.replace(/\+/g, " ");  
                const match = plain.match(/plan\s(\d+)\sby\suser\s(\d+)/);

                if (match) {
                    plan_id = match[1];
                    user_id = match[2];
                }
            }

            console.log("PARSED:", { user_id, plan_id });

            const [[txn]] = await db.query(
                "SELECT * FROM transactions WHERE id = ?",
                [orderId]
            );


            const createDate = formatDate(new Date());


            if (!txn && user_id && plan_id) {
                await db.query(
                    `INSERT INTO transactions 
                        (id, user_id, plan_id, plan_name, amount, status, payment_method, transaction_date)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        orderId,
                        user_id,
                        plan_id,
                        `Plan ${plan_id}`,
                        req.query.amount || 0,
                        "pending",
                        "momo",
                        createDate
                    ]
                );
                console.log(">>> TRANSACTION INSERTED");
            }


            const [[finalTxn]] = await db.query(
                "SELECT user_id, plan_id FROM transactions WHERE id = ?",
                [orderId]
            );

            if (!finalTxn) {
                console.log(">>> ERROR: Không tìm thấy giao dịch để cập nhật premium");
                return;
            }


            const [[plan]] = await db.query(
                "SELECT duration_days FROM subscription_plans WHERE id = ?",
                [finalTxn.plan_id]
            );


            await db.query(
                "UPDATE transactions SET status='completed' WHERE id = ?",
                [orderId]
            );


            await db.query(
                `
                INSERT INTO user_subscriptions
                (user_id, subscription_plan_id, duration_days, status, payment_status, payment_gateway)
                VALUES (?, ?, ?, 'active', 'completed', 'momo')
                ON DUPLICATE KEY UPDATE
                    duration_days = VALUES(duration_days),
                    status = 'active',
                    payment_status='completed',
                    updated_at = NOW()
                `,
                [finalTxn.user_id, finalTxn.plan_id, plan.duration_days]
            );

            console.log(">>> PREMIUM UPDATED FOR USER:", finalTxn.user_id);

        } catch (err) {
            console.log("AUTO CONFIRM ERROR:", err);
        }
    }


    res.send(`
        <html>
        <head><meta charset="UTF-8"></head>
        <body style="text-align:center; font-family: sans-serif;">
            <h2>Thanh toán MoMo thành công!</h2>
            <p>Bạn có thể quay lại ứng dụng.</p>
        </body>
        </html>
    `);
});




app.listen(port, () => {
    console.log("MoMo Server running on port " + port);
});
