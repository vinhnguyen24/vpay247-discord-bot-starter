import "dotenv/config";
import crypto from "crypto";
import express from "express";
import {
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  REST,
  Routes,
  SlashCommandBuilder,
} from "discord.js";

const {
  DISCORD_BOT_TOKEN,
  DISCORD_CLIENT_ID,
  DISCORD_GUILD_ID,
  DISCORD_VIP_ROLE_ID,
  VPAY247_API_BASE = "https://vpay247.net",
  VPAY247_API_KEY,
  VPAY247_WEBHOOK_SECRET,
  PUBLIC_REDIRECT_URL,
  WEBHOOK_PORT = "4000",
  DEFAULT_ORDER_VND = "300000",
} = process.env;

if (!DISCORD_BOT_TOKEN || !DISCORD_CLIENT_ID || !VPAY247_API_KEY || !VPAY247_WEBHOOK_SECRET) {
  console.error(
    "Missing required environment variables. Copy .env.example to .env and fill in Discord + VPay247 credentials."
  );
  process.exit(1);
}

const MIN_VIETQR_ORDER_VND = 300_000;

/**
 * NOTE FOR PRODUCTION:
 * Replace this in-memory Set with a persistent database table keyed by `order_id`
 * so webhook retries across bot restarts stay idempotent.
 */
const fulfilledOrders = new Set();

function verifyVPay247Signature(rawBody, timestampHeader, signatureHeader, secret) {
  if (!timestampHeader || !signatureHeader) return false;
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts)) return false;

  // Guard against replay attacks older than 5 minutes (300 seconds)
  const ageSec = Math.abs(Math.floor(Date.now() / 1000) - ts);
  if (ageSec > 300) return false;

  const expected =
    "v1=" +
    crypto
      .createHmac("sha256", secret)
      .update(`${timestampHeader}.${rawBody}`)
      .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(signatureHeader, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

async function createCheckoutSession({ userId, guildId, roleId, amountVnd }) {
  const payload = {
    amount_vnd: amountVnd,
    purchase_mode: "webhook_custom",
    metadata: {
      discord_user_id: userId,
      guild_id: guildId,
      role_id: roleId,
      plan_code: "vip_30d",
    },
  };

  if (PUBLIC_REDIRECT_URL) {
    payload.success_redirect_url = PUBLIC_REDIRECT_URL;
  }

  const res = await fetch(`${VPAY247_API_BASE.replace(/\/$/, "")}/api/v1/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${VPAY247_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json();
  if (!res.ok || !data?.checkout_url) {
    throw new Error(`VPay247 create session failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

async function registerSlashCommands() {
  const commands = [
    new SlashCommandBuilder()
      .setName("buy")
      .setDescription("Create a VietQR checkout link to unlock VIP access")
      .addIntegerOption((opt) =>
        opt
          .setName("amount_vnd")
          .setDescription(`Amount in VND (minimum ${MIN_VIETQR_ORDER_VND.toLocaleString("en-US")})`)
          .setRequired(false)
          .setMinValue(MIN_VIETQR_ORDER_VND)
      )
      .toJSON(),
  ];

  const rest = new REST({ version: "10" }).setToken(DISCORD_BOT_TOKEN);
  if (DISCORD_GUILD_ID) {
    await rest.put(Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID), {
      body: commands,
    });
  } else {
    await rest.put(Routes.applicationCommands(DISCORD_CLIENT_ID), { body: commands });
  }
  console.log("[Discord] Registered /buy slash command.");
}

client.once(Events.ClientReady, (readyClient) => {
  console.log(`[Discord] Logged in as ${readyClient.user.tag}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "buy") return;

  const requestedAmount =
    interaction.options.getInteger("amount_vnd") ??
    Math.max(Number(DEFAULT_ORDER_VND) || MIN_VIETQR_ORDER_VND, MIN_VIETQR_ORDER_VND);

  if (requestedAmount < MIN_VIETQR_ORDER_VND) {
    await interaction.reply({
      content: `Minimum VietQR checkout amount is ${MIN_VIETQR_ORDER_VND.toLocaleString("en-US")} VND.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const session = await createCheckoutSession({
      userId: interaction.user.id,
      guildId: interaction.guildId || DISCORD_GUILD_ID || "",
      roleId: DISCORD_VIP_ROLE_ID || "",
      amountVnd: requestedAmount,
    });

    await interaction.editReply({
      content: [
        `**Order ${session.order_code}** is ready (${Number(session.amount_vnd).toLocaleString("en-US")} VND).`,
        `Open the secure banking QR link below to complete payment:`,
        session.checkout_url,
        "",
        "Your Discord role will be assigned automatically within seconds after confirmation.",
      ].join("\n"),
    });
  } catch (err) {
    console.error("[Discord][/buy] Error:", err);
    await interaction.editReply({
      content: "Could not initialize checkout session right now. Please try again later.",
    });
  }
});

// Express Webhook Server (raw body required for HMAC-SHA256 verification)
const app = express();

app.post("/webhooks/vpay247", express.raw({ type: "application/json" }), async (req, res) => {
  const ts = req.header("X-KeyPay-Timestamp") || "";
  const sig = req.header("X-KeyPay-Signature") || "";
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";

  if (!verifyVPay247Signature(rawBody, ts, sig, VPAY247_WEBHOOK_SECRET)) {
    return res.status(401).json({ error: "INVALID_SIGNATURE" });
  }

  const event = JSON.parse(rawBody);
  if (event?.event !== "order.paid") {
    return res.status(200).json({ ok: true, ignored: event?.event || "unknown" });
  }

  const orderId = String(event.order_id || "");
  if (!orderId || fulfilledOrders.has(orderId)) {
    return res.status(200).json({ ok: true, duplicate: true });
  }

  const meta = event.metadata || {};
  const guildId = String(meta.guild_id || DISCORD_GUILD_ID || "");
  const discordUserId = String(meta.discord_user_id || "");
  const roleId = String(meta.role_id || DISCORD_VIP_ROLE_ID || "");

  try {
    if (guildId && discordUserId && roleId) {
      const guild = await client.guilds.fetch(guildId);
      const member = await guild.members.fetch(discordUserId);
      await member.roles.add(roleId, `VPay247 order ${event.order_code}`);
      await member
        .send(
          `Payment confirmed for **${event.order_code}**. Your VIP role in **${guild.name}** is now active!`
        )
        .catch(() => null);
    }

    fulfilledOrders.add(orderId);
    console.log(`[Webhook] Fulfilled order ${event.order_code} for user ${discordUserId}`);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("[Webhook] Fulfillment error:", err);
    return res.status(500).json({ error: "FULFILLMENT_FAILED" });
  }
});

app.get("/health", (_req, res) => {
  res.status(200).json({ ok: true, service: "vpay247-discord-bot-starter" });
});

async function main() {
  await registerSlashCommands();
  await client.login(DISCORD_BOT_TOKEN);
  const port = Number(WEBHOOK_PORT) || 4000;
  app.listen(port, () => {
    console.log(`[Webhook] Listening for VPay247 events on port ${port} (/webhooks/vpay247)`);
  });
}

main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
