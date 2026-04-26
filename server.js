const express = require("express");
const cors = require("cors");
const mysql = require("mysql2");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcrypt");
require("dotenv").config();

const app = express();
const BASE_URL = process.env.BASE_URL;

// =========================
// MIDDLEWARE
// =========================
app.use(cors());
app.use(express.json({ limit: "20mb" }));
app.use(express.urlencoded({ extended: true, limit: "20mb" }));

// =========================
// ENSURE UPLOADS FOLDER
// =========================
const uploadDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir);
}

// =========================
// STATIC FILES
// =========================
app.use("/uploads", express.static(uploadDir));

// =========================
// DB CONNECTION (POOL)
// =========================
const db = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  port: process.env.DB_PORT || 3306,
  waitForConnections: true,
  connectionLimit: 10,
});

// =========================
// TEST ROUTE
// =========================
app.get("/", (req, res) => {
  res.send("API Running");
});

// =========================
// API
// =========================
app.get("/api/pricing", (req, res) => {
  res.json({
    premium_price: 200,
    currency: "PKR",
    duration: "month",
  });
});

// =========================
// 🔐 ADMIN LOGIN (SECURE - BCRYPT + .ENV)
// =========================
app.post("/api/admin/login", async (req, res) => {
  try {
    const { pin } = req.body;

    if (!pin) {
      return res.status(400).json({
        success: false,
        error: "PIN is required",
      });
    }

    const isMatch = await bcrypt.compare(
      pin,
      process.env.ADMIN_PIN_HASH
    );

    if (isMatch) {
      return res.json({
        success: true,
        token: "admin-" + Date.now(),
      });
    }

    return res.status(401).json({
      success: false,
      error: "Invalid PIN",
    });
  } catch (err) {
    console.log("ADMIN LOGIN ERROR:", err);
    return res.status(500).json({
      success: false,
      error: "Server error",
    });
  }
});

// =========================
// IMAGE UPLOAD
// =========================
app.post("/api/upload", (req, res) => {
  try {
    const { image } = req.body;

    if (!image) {
      return res.status(400).json({ error: "No image provided" });
    }

    const buffer = Buffer.from(image, "base64");
    const fileName = Date.now() + ".jpg";
    const filePath = path.join(uploadDir, fileName);

    fs.writeFileSync(filePath, buffer);

    const imageUrl = `${BASE_URL}/uploads/${fileName}`;
    res.json({ imageUrl });
  } catch (err) {
    console.log("UPLOAD ERROR:", err);
    res.status(500).json({ error: "Upload failed" });
  }
});

// =========================
// GET CATEGORIES
// =========================
app.get("/api/categories", (req, res) => {
  db.query("SELECT * FROM categories ORDER BY name ASC", (err, results) => {
    if (err) return res.status(500).json({ error: "Database error" });
    res.json({ categories: results });
  });
});

// =========================
// GET PROVIDERS (NEARBY)
// =========================
app.get("/api/providers/nearby", (req, res) => {
  const { lat, lng, category_id, range } = req.query;

  if (!lat || !lng) {
    return res.status(400).json({ error: "lat & lng required" });
  }

  const userLat = parseFloat(lat);
  const userLng = parseFloat(lng);
  const radius = parseFloat(range) || 5;

  let sql = `
    SELECT p.*, c.name AS category_name
    FROM providers p
    JOIN categories c ON p.category_id = c.id
  `;

  const params = [];

  if (category_id && category_id !== "All") {
    sql += " WHERE p.category_id = ?";
    params.push(category_id);
  }

  db.query(sql, params, (err, results) => {
    if (err) return res.status(500).json({ error: "Database error" });

    const toRad = (v) => (v * Math.PI) / 180;

    const getDistance = (lat1, lon1, lat2, lon2) => {
      const R = 6371;
      const dLat = toRad(lat2 - lat1);
      const dLon = toRad(lon2 - lon1);

      const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) *
          Math.cos(toRad(lat2)) *
          Math.sin(dLon / 2) ** 2;

      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      return R * c;
    };

    const now = new Date();

    const filtered = results
      .map((p) => {
        const distance = getDistance(
          userLat,
          userLng,
          parseFloat(p.lat),
          parseFloat(p.lng)
        );

        const isActiveFeatured =
          p.featured_until && new Date(p.featured_until) > now;

        return { ...p, distance, isActiveFeatured };
      })
      .filter((p) => p.distance <= radius)
      .sort((a, b) => {
        if (b.isActiveFeatured !== a.isActiveFeatured) {
          return b.isActiveFeatured - a.isActiveFeatured;
        }
        return a.distance - b.distance;
      });

    res.json({ providers: filtered });
  });
});

// =========================
// ADD PROVIDER
// =========================
app.post("/api/providers", (req, res) => {
  const {
    name,
    category_id,
    lat,
    lng,
    phone,
    description,
    image_url,
  } = req.body;

  if (!name || !category_id || !lat || !lng) {
    return res.status(400).json({
      error: "Missing required fields",
    });
  }

  const sql = `
    INSERT INTO providers
    (name, category_id, lat, lng, phone, description, image_url)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `;

  db.query(
    sql,
    [
      name,
      category_id,
      lat,
      lng,
      phone || null,
      description || null,
      image_url || null,
    ],
    (err, result) => {
      if (err) {
        if (err.code === "ER_DUP_ENTRY") {
          return res.status(409).json({
            error: "Provider already exists in this category",
          });
        }

        console.log("DB ERROR:", err);
        return res.status(500).json({ error: "Database error" });
      }

      res.json({
        success: true,
        providerId: result.insertId,
      });
    }
  );
});

// =========================
// FEATURE PROVIDER (SAFE USE ONLY)
// =========================
app.post("/api/feature/:id", (req, res) => {
  const { id } = req.params;

  if (!id || id === "undefined") {
    return res.status(400).json({ error: "Invalid provider id" });
  }

  const sql = `
    UPDATE providers
    SET 
      is_featured = 1,
      featured_at = NOW(),
      featured_until = DATE_ADD(NOW(), INTERVAL 30 DAY)
    WHERE id = ?
    AND (featured_until IS NULL OR featured_until < NOW())
  `;

  db.query(sql, [id], (err, result) => {
    if (err) {
      console.log("FEATURE ERROR:", err);
      return res.status(500).json({ error: "Database error" });
    }

    if (result.affectedRows === 0) {
      return res.status(400).json({
        error: "Already featured or provider not found",
      });
    }

    res.json({
      success: true,
      message: "Provider is now featured for 30 days",
    });
  });
});

// =========================
// CREATE PAYMENT REQUEST
// =========================
app.post("/api/payment-request", (req, res) => {
  const { provider_id, transaction_id, phone } = req.body;

  if (!provider_id || !transaction_id) {
    return res.status(400).json({
      error: "provider_id and transaction_id are required",
    });
  }

  const checkSql = `
    SELECT id 
    FROM payment_requests 
    WHERE provider_id = ? AND status = 'pending'
    LIMIT 1
  `;

  db.query(checkSql, [provider_id], (checkErr, rows) => {
    if (checkErr) {
      return res.status(500).json({ error: "Database error" });
    }

    if (rows.length > 0) {
      return res.status(400).json({
        error: "You already have a pending payment request",
      });
    }

    const insertSql = `
      INSERT INTO payment_requests 
      (provider_id, transaction_id, phone, status, created_at)
      VALUES (?, ?, ?, 'pending', NOW())
    `;

    db.query(
      insertSql,
      [provider_id, transaction_id, phone || null],
      (err, result) => {
        if (err) {
          return res.status(500).json({ error: "Database error" });
        }

        res.json({
          success: true,
          requestId: result.insertId,
          message: "Payment request submitted successfully",
        });
      }
    );
  });
});

// =========================
// GET PAYMENT REQUESTS
// =========================
app.get("/api/payment-requests", (req, res) => {
  db.query(
    "SELECT * FROM payment_requests ORDER BY created_at DESC",
    (err, results) => {
      if (err) {
        return res.status(500).json({ error: "Database error" });
      }

      res.json({ requests: results });
    }
  );
});

// =========================
// APPROVE PAYMENT
// =========================
app.post("/api/payment-approve/:id", (req, res) => {
  const { id } = req.params;

  db.query(
    "SELECT * FROM payment_requests WHERE id = ?",
    [id],
    (err, results) => {
      if (err || results.length === 0) {
        return res.status(404).json({ error: "Request not found" });
      }

      const request = results[0];

      if (request.status !== "pending") {
        return res.status(400).json({ error: "Already processed" });
      }

      const featureSql = `
        UPDATE providers
        SET 
          is_featured = 1,
          featured_at = NOW(),
          featured_until = DATE_ADD(NOW(), INTERVAL 30 DAY)
        WHERE id = ?
      `;

      db.query(featureSql, [request.provider_id], (err2) => {
        if (err2) {
          return res.status(500).json({ error: "Database error" });
        }

        db.query(
          "UPDATE payment_requests SET status='approved' WHERE id = ?",
          [id]
        );

        res.json({
          success: true,
          message: "Payment approved & featured activated",
        });
      });
    }
  );
});

// =========================
// REJECT PAYMENT
// =========================
app.post("/api/payment-reject/:id", (req, res) => {
  const { id } = req.params;

  db.query(
    "UPDATE payment_requests SET status='rejected' WHERE id = ?",
    [id],
    (err) => {
      if (err) {
        return res.status(500).json({ error: "Database error" });
      }

      res.json({ success: true, message: "Payment rejected" });
    }
  );
});

// =========================
// FIND PROVIDER
// =========================
app.get("/api/provider/find", (req, res) => {
  const { phone, category_id } = req.query;

  if (!phone || !category_id) {
    return res.status(400).json({
      error: "phone and category_id are required",
    });
  }

  const sql = `
    SELECT *
    FROM providers
    WHERE phone = ? AND category_id = ?
    LIMIT 1
  `;

  db.query(sql, [phone, category_id], (err, results) => {
    if (err) {
      return res.status(500).json({ error: "Database error" });
    }

    if (results.length === 0) {
      return res.status(404).json({
        error: "Provider not found",
      });
    }

    res.json({
      providerId: results[0].id,
      provider: results[0],
    });
  });
});

// =========================
// START SERVER
// =========================
const PORT = process.env.PORT || 5000;

app.listen(PORT, "0.0.0.0", () => {
  console.log("Server running on port", PORT);
});