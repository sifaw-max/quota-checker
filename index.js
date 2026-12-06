const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder } = require('discord.js');
const express = require('express');
const cron = require('node-cron');
const fs = require('fs');

const SERVER_ID = '1568190897554718820';
const QUOTA_CHANNEL_ID = '1578817882266017852';
const BASE_ROLE_NAME = 'MoFR Personnel';
const CUSTOM_EMOJI_NAME = 'MoFR';
const DEFAULT_START_DATE = '2026-12-06';

const ALLOWED_COMMAND_ROLES = [
  '---HICUH---'
];

const BIWEEKLY_POINT_QUOTAS = [
  { roleName: '3rd Class Diplomat', required: 4 },
  { roleName: '2nd Class Diplomat', required: 3 },
  { roleName: '1st Class Diplomat', required: 3 },
  { roleName: 'Ambassador', required: 2 },
  { roleName: 'Leading Ambassador', required: 1 }
];

const DO_REQUIRED_EVENTS = 2;
const SDO_REQUIRED_EVENTS = 2;

const STATE_FILE = './cycle_state.json';

function getCycleStartDate() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (data.startDate) return data.startDate;
    }
  } catch (err) {
    console.error('Error reading state file:', err);
  }
  return DEFAULT_START_DATE;
}

function resetCycleToToday() {
  const now = new Date();
  const romeDateStr = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' });
  fs.writeFileSync(STATE_FILE, JSON.stringify({ startDate: romeDateStr }));
  return romeDateStr;
}

function getMofrEmoji(guild) {
  const emoji = guild.emojis.cache.find(
    (e) => e.name.toLowerCase() === CUSTOM_EMOJI_NAME.toLowerCase()
  );
  return emoji ? emoji.toString() : ':MoFR:';
}

const app = express();
app.get('/', (req, res) => res.send('Bot is online!'));
app.listen(8000, () => console.log('Web server active on port 8000'));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

function countPoints(member) {
  let total = 0;
  member.roles.cache.forEach((role) => {
    const match = role.name.trim().match(/^point\s+(\d+)$/i);
    if (match) total += parseInt(match[1], 10);
  });
  return total;
}

function countEvents(member) {
  let total = 0;
  member.roles.cache.forEach((role) => {
    const match = role.name.trim().match(/^(?:events?|point)\s+(\d+)$/i);
    if (match) total += parseInt(match[1], 10);
  });
  return total;
}

function isLOA(member) {
  return member.roles.cache.some((r) =>
    r.name.trim().toLowerCase().startsWith('loa')
  );
}

function isSilentlyExempt(member) {
  return member.roles.cache.some((r) => {
    const name = r.name.trim().toLowerCase();
    return name.includes('logistics') || name === 'diplomatic intern';
  });
}

function hasExactRole(member, roleName) {
  return member.roles.cache.some(
    (r) => r.name.trim().toLowerCase() === roleName.toLowerCase()
  );
}

function isSDOPlus(member) {
  return member.roles.cache.some((r) =>
    r.name.trim().toLowerCase().startsWith('senior diplomatic')
  );
}

function canUseCommand(member) {
  return member.roles.cache.some((r) =>
    ALLOWED_COMMAND_ROLES.some(
      (allowed) => allowed.trim().toLowerCase() === r.name.trim().toLowerCase()
    )
  );
}

async function sendChunkedMessage(channel, fullText, userIds) {
  const uniqueIds = [...new Set(userIds)];
  if (fullText.length <= 1950) {
    return channel.send({
      content: fullText,
      allowedMentions: { users: uniqueIds }
    });
  }

  const lines = fullText.split('\n');
  let currentChunk = '';
  for (const line of lines) {
    if ((currentChunk + '\n' + line).length > 1950) {
      await channel.send({ content: currentChunk, allowedMentions: { users: uniqueIds } });
      currentChunk = line;
    } else {
      currentChunk = currentChunk ? currentChunk + '\n' + line : line;
    }
  }
  if (currentChunk) {
    await channel.send({ content: currentChunk, allowedMentions: { users: uniqueIds } });
  }
}

async function checkQuotas(guild, runBiWeekly = true) {
  const channel = guild.channels.cache.get(QUOTA_CHANNEL_ID);
  if (!channel) return console.log('Error: Channel not found.');

  await guild.members.fetch();
  await guild.emojis.fetch();

  const mofrEmoji = getMofrEmoji(guild);
  const passedList = [];
  const failedList = [];
  const loaList = [];
  const allPingedUserIds = [];

  guild.members.cache.forEach((member) => {
    if (member.user.bot) return;
    if (!hasExactRole(member, BASE_ROLE_NAME)) return;
    if (isSilentlyExempt(member)) return;

    if (isLOA(member)) {
      loaList.push(`<@${member.id}>`);
      allPingedUserIds.push(member.id);
      return;
    }

    if (isSDOPlus(member)) {
      const events = countEvents(member);
      const line = `<@${member.id}> — **Senior Diplomatic Officer+** (${events}/${SDO_REQUIRED_EVENTS} weekly events)`;
      if (events >= SDO_REQUIRED_EVENTS) {
        passedList.push(line);
      } else {
        failedList.push(line);
      }
      allPingedUserIds.push(member.id);
      return;
    }

    if (!runBiWeekly) return;

    if (hasExactRole(member, 'Diplomatic Officer')) {
      const events = countEvents(member);
      const line = `<@${member.id}> — **Diplomatic Officer** (${events}/${DO_REQUIRED_EVENTS} bi-weekly events)`;
      if (events >= DO_REQUIRED_EVENTS) {
        passedList.push(line);
      } else {
        failedList.push(line);
      }
      allPingedUserIds.push(member.id);
      return;
    }

    for (const rank of BIWEEKLY_POINT_QUOTAS) {
      if (hasExactRole(member, rank.roleName)) {
        const points = countPoints(member);
        const line = `<@${member.id}> — **${rank.roleName}** (${points}/${rank.required} bi-weekly points)`;
        if (points >= rank.required) {
          passedList.push(line);
        } else {
          failedList.push(line);
        }
        allPingedUserIds.push(member.id);
        break;
      }
    }
  });

  const checkTitle = runBiWeekly ? 'Bi-Weekly & Weekly Quota Reset' : 'Weekly Quota Reset (SDO+)';
  const passedSection = passedList.length > 0 ? passedList.join('\n') : '_None_';
  const failedSection = failedList.length > 0 ? failedList.join('\n') : '_None_';
  const loaSection = loaList.length > 0 ? loaList.join('\n') : '_None_';

  const reportMessage =
    `${mofrEmoji} **${checkTitle} — ${BASE_ROLE_NAME}** ${mofrEmoji}\n\n` +
    `✅ **Passed Quota (${passedList.length}):**\n${passedSection}\n\n` +
    `⚠️ **Failed Quota (${failedList.length}):**\n${failedSection}\n\n` +
    `🌴 **LOA (${loaList.length}):**\n${loaSection}`;

  await sendChunkedMessage(channel, reportMessage, allPingedUserIds);
}

client.once('ready', async () => {
  console.log(`Bot logged in as ${client.user.tag}!`);

  const commands = [
    new SlashCommandBuilder()
      .setName('larpatron3000')
      .setDescription('Skip the timer, run the full quota reset immediately, and restart the 14-day cycle')
      .toJSON()
  ];

  const rest = new REST({ version: '10' }).setToken(process.env.TOKEN);
  try {
    await rest.put(Routes.applicationGuildCommands(client.user.id, SERVER_ID), { body: commands });
    console.log('Slash command /larpatron3000 registered successfully!');
  } catch (error) {
    console.error('Error registering slash command:', error);
  }

  cron.schedule('0 20 * * 0', async () => {
    const startStr = getCycleStartDate();
    const start = new Date(startStr + 'T00:00:00');
    const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' });
    const today = new Date(todayStr + 'T00:00:00');

    const diffDays = Math.floor((today - start) / (1000 * 60 * 60 * 24));
    const isBiWeeklyDay = diffDays >= 0 && diffDays % 14 === 0;

    const guild = client.guilds.cache.get(SERVER_ID);
    if (guild) {
      await checkQuotas(guild, isBiWeeklyDay);
    }
  }, {
    timezone: 'Europe/Rome'
  });
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === 'larpatron3000') {
    if (!canUseCommand(interaction.member)) {
      return interaction.reply({
        content: '❌ You do not have the required role (`---HICUH---`) to use this command.',
        ephemeral: true
      });
    }

    const mofrEmoji = getMofrEmoji(interaction.guild);
    await interaction.reply({
      content: `${mofrEmoji} **Skip activated!** Running the full quota reset now and restarting the 2-week timer from today. ${mofrEmoji}`,
      ephemeral: true
    });

    resetCycleToToday();
    await checkQuotas(interaction.guild, true);
  }
});

client.login(process.env.TOKEN);

});

client.login(process.env.TOKEN);
