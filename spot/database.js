require("dotenv").config();

const { createClient } = require("@supabase/supabase-js");

function cleanEnvValue(raw) {
  let val = String(raw || "").trim();
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1).trim();
  }
  return val;
}

let supabase = null;
if (process.env.SPOT_DISABLE_SUPABASE !== "1") {
  const url = cleanEnvValue(process.env.SUPABASE_URL);
  const key = cleanEnvValue(process.env.SUPABASE_KEY);
  if (/^https?:\/\//i.test(url) && key) {
    supabase = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
  }
}

module.exports = supabase;
