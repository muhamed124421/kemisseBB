const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cookieParser = require('cookie-parser');
const axios = require('axios');

const app = express(); // <-- ይህ መስመር ከ app.use ቀድሞ መጻፍ አለበት!
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser('kemisse-bbis-super-secret-key'));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser('kemisse-bbis-super-secret-key'));

// ⚠️ የ SHEETDB API ሊንክዎን እዚህ ያስገቡ ⚠️
const SHEETDB_API_URL = "https://sheetdb.io/api/v1/xltz0prg7g5s9"; 

const USERS_FILE = path.join(__dirname, 'users.json');
const DONORS_FILE = path.join(__dirname, 'donors.json');
const LAB_FILE = path.join(__dirname, 'lab_records.json');

const readData = (filePath) => {
    try {
        if (!fs.existsSync(filePath)) return [];
        const content = fs.readFileSync(filePath, 'utf8');
        return content ? JSON.parse(content) : [];
    } catch (e) { return []; }
};

const writeData = (filePath, data) => {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
};

const hashPassword = (password) => {
    return crypto.createHash('sha256').update(password).digest('hex');
};

// Default Master Admin መፍጠሪያ
(() => {
    let users = readData(USERS_FILE);
    if (!users.some(u => u.role === 'ADMIN')) {
        users.push({ username: 'admin', password: hashPassword('admin123'), role: 'ADMIN' });
        writeData(USERS_FILE, users);
    }
})();

// SECURITY MIDDLEWARES
const authenticate = (req, res, next) => {
    const session = req.signedCookies.session;
    if (!session) {
        if (req.path.startsWith('/api/')) return res.status(401).json({ error: "Unauthorized" });
        return res.sendFile(path.join(__dirname, 'login.html'));
    }
    req.user = session;
    next();
};

const authorize = (allowedRoles) => {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.role)) {
            return res.status(403).send('<h1>403 Forbidden</h1><p>Access Denied.</p><a href="/">Return Home</a>');
        }
        next();
    };
};

// AUTH ENGINES
app.post('/auth/login', (req, res) => {
    const { username, password } = req.body;
    const users = readData(USERS_FILE);
    const user = users.find(u => u.username === username.toLowerCase().trim());
    if (!user || user.password !== hashPassword(password)) {
        return res.redirect('/?error=Invalid Credentials Provided');
    }
    res.cookie('session', { username: user.username, role: user.role }, { signed: true, maxAge: 7200000 });
    res.redirect('/');
});

app.get('/auth/logout', (req, res) => {
    res.clearCookie('session');
    res.redirect('/');
});

// ADMIN: ሠራተኞችን መቆጣጠሪያ
app.post('/api/admin/create-user', authenticate, authorize(['ADMIN']), (req, res) => {
    const { username, password, role } = req.body;
    const cleanUser = username.toLowerCase().trim();
    if (!cleanUser || !password || !role) return res.status(400).send("All parameters are required");
    let users = readData(USERS_FILE);
    if (users.some(u => u.username === cleanUser)) return res.status(400).send("Username already exists");
    users.push({ username: cleanUser, password: hashPassword(password), role: role.toUpperCase() });
    writeData(USERS_FILE, users);
    res.redirect('/');
});

app.post('/api/admin/delete-user', authenticate, authorize(['ADMIN']), (req, res) => {
    const { username } = req.body;
    if (username === req.user.username) return res.status(400).send("Cannot delete your own active account");
    let users = readData(USERS_FILE);
    users = users.filter(u => u.username !== username);
    writeData(USERS_FILE, users);
    res.redirect('/');
});
// DATA ADMIN: የለጋሾችን መረጃ ማስገቢያ (ከተሻሻሉ ቀናት እና ቦታዎች ጋር)
app.post('/api/data-admin/donor', authenticate, authorize(['DATA_ADMIN', 'ADMIN']), async (req, res) => {
    const { din, fullName, age, donationDate, donationEntryDate, phone, site, donationType } = req.body;
    if (!din || !fullName || !phone) return res.status(400).json({ error: "Missing required core info fields" });
    let donors = readData(DONORS_FILE);
    let lab = readData(LAB_FILE);
    if (donors.some(d => d.din === din)) return res.status(400).json({ error: "DIN already exists in system database" });
    
    // በ JSON ፋይል ውስጥ ማስቀመጥ
    donors.push({ din, fullName, age: parseInt(age), donationDate, donationEntryDate, phone, site, donationType });
    lab.push({ din, bloodGroup: "PENDING", hiv: "PENDING", hepB: "PENDING", hepC: "PENDING", syphilis: "PENDING", analyst: req.user.username });
    writeData(DONORS_FILE, donors);
    writeData(LAB_FILE, lab);
    try {
        const sheetData = {
            data: [{
                "DIN": din,
                "FULL NAME": fullName,
                "AGE": age,
                "SEX": req.body.sex || "NOT SPECIFIED",
                "DONATION SITE": site, // Center Clinic ወይም Mobile Clinic
                "ACTUAL DONATION DATE": donationDate, // እውነተኛ የልገሳ ቀን
                "ENROLLMENT DATE": donationEntryDate, // በሰርቨሩ የተመዘገበበት ቀን
                "DONATION TYPE": donationType,
                "BLOOD GROUP": "PENDING",
                "TTIS RESULT": "PENDING",
                "NEXT ROUND DONATION DATE": "PENDING"
            }]
        };
        await axios.post(SHEETDB_API_URL, sheetData);
    } catch (e) { console.error("Google Sheet Sync Warning:", e.message); }
    res.status(201).json({ message: "Donor Profile Registered Successfully" });
});
// LAB TECHNICIAN: የላብራቶሪ ምርመራ ውጤት ማስገቢያ
app.put('/api/lab/record/:din', authenticate, authorize(['LAB_TECH', 'ADMIN']), async (req, res) => {
    const { bloodGroup, hiv, hepB, hepC, syphilis } = req.body;
    let lab = readData(LAB_FILE);
    const entity = lab.find(r => r.din === req.params.din);
    if (!entity) return res.status(404).json({ error: "Target donor sample processing mapping node missing" });
    entity.bloodGroup = bloodGroup;
    entity.hiv = hiv;
    entity.hepB = hepB;
    entity.hepC = hepC;
    entity.syphilis = syphilis;
    entity.analyst = req.user.username;
    writeData(LAB_FILE, lab);

    try {
        let ttisResult = "NON-REACTIVE";
        if (hiv === "REACTIVE" || hepB === "REACTIVE" || hepC === "REACTIVE" || syphilis === "REACTIVE") {
            ttisResult = "REACTIVE";
        }
        let nextRoundDate = "DEFERRED";
        if (ttisResult === "NON-REACTIVE") {
            const today = new Date();
            today.setDate(today.getDate() + 90);
            nextRoundDate = today.toISOString().split('T')[0];
        }
        const updateData = {
            "BLOOD GROUP": bloodGroup,
            "TTIS RESULT": ttisResult,
            "NEXT ROUND DONATION DATE": nextRoundDate
        };
        await axios.put(SHEETDB_API_URL + "/DIN/" + req.params.din, { data: updateData });
    } catch (e) { console.error("Google Sheet Update Warning:", e.message); }
    res.json({ message: "Biological assays synchronized perfectly", data: entity });
});

// FRONTEND ROADS
app.get('/api/current-user', authenticate, (req, res) => {
    res.json(req.user);
});

app.get('/', authenticate, (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// SERVER INITIALIZATION
app.listen(PORT, () => {
    console.log("🚀 ሰርቨሩ በፖርት " + PORT + " ላይ በተሳካ ሁኔታ ተነስቷል!");
});
