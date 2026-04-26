const bcrypt = require("bcrypt");

const pin = "1234"; // your admin PIN

bcrypt.hash(pin, 10, (err, hash) => {
  console.log("HASH:", hash);
});