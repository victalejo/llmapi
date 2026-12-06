import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb, initDb } from '../../db/index.js';
import {
  appendMessage,
  createConversation,
  deleteConversation,
  deleteConversationsOf,
  dropTrailingAssistant,
  getConversation,
  historyForModel,
  listConversations,
  MAX_TITLE_LENGTH,
  updateConversation,
  usedWebContent,
} from '../../services/chat-store.js';

const ALICE = 1;
const BOB = 2;

beforeAll(() => {
  initDb(':memory:');
});

beforeEach(() => {
  getDb().prepare('DELETE FROM chat_conversations').run();
});

describe('chat store', () => {
  it('creates conversations and lists only the owner\'s, newest first', () => {
    const first = createConversation(ALICE, { model: 'victalejo-v1' }, 1000);
    const second = createConversation(ALICE, { title: 'Recetas' }, 2000);
    createConversation(BOB, {}, 3000);

    expect(first).toMatchObject({ title: '', model: 'victalejo-v1', messages: [] });
    expect(listConversations(ALICE).map(c => c.id)).toEqual([second.id, first.id]);
    expect(listConversations(BOB)).toHaveLength(1);
  });

  it('never returns or changes another owner\'s conversation', () => {
    const mine = createConversation(ALICE, {});
    expect(getConversation(BOB, mine.id)).toBeNull();
    expect(updateConversation(BOB, mine.id, { title: 'x' })).toBeNull();
    expect(deleteConversation(BOB, mine.id)).toBe(false);
    expect(getConversation(ALICE, mine.id)).not.toBeNull();
  });

  it('appends messages in order and moves the conversation to the top', () => {
    const older = createConversation(ALICE, {}, 1000);
    const newer = createConversation(ALICE, {}, 2000);
    appendMessage(older.id, { role: 'user', content: 'hola' }, 3000);
    appendMessage(older.id, { role: 'assistant', content: '¡Hola!', model: 'victalejo-v1' }, 3001);

    const loaded = getConversation(ALICE, older.id)!;
    expect(loaded.messages.map(m => [m.role, m.content, m.model])).toEqual([
      ['user', 'hola', null],
      ['assistant', '¡Hola!', 'victalejo-v1'],
    ]);
    expect(listConversations(ALICE)[0].id).toBe(older.id);
    expect(listConversations(ALICE)[1].id).toBe(newer.id);
  });

  it('renames with a trimmed, capped title and changes the model', () => {
    const conv = createConversation(ALICE, {});
    const updated = updateConversation(ALICE, conv.id, { title: `  ${'a'.repeat(MAX_TITLE_LENGTH + 10)}  `, model: 'victalejo-profe' })!;
    expect(updated.title).toHaveLength(MAX_TITLE_LENGTH);
    expect(updated.model).toBe('victalejo-profe');
  });

  it('builds the model history without error bubbles', () => {
    const conv = createConversation(ALICE, {});
    appendMessage(conv.id, { role: 'user', content: 'uno' });
    appendMessage(conv.id, { role: 'assistant', content: 'falló', isError: true });
    appendMessage(conv.id, { role: 'user', content: 'dos' });
    expect(historyForModel(conv.id)).toEqual([
      { role: 'user', content: 'uno' },
      { role: 'user', content: 'dos' },
    ]);
  });

  it('keeps only the most recent messages for the model', () => {
    const conv = createConversation(ALICE, {});
    for (let i = 0; i < 5; i++) appendMessage(conv.id, { role: 'user', content: `m${i}` });
    expect(historyForModel(conv.id, 2).map(m => m.content)).toEqual(['m3', 'm4']);
  });

  it('drops the trailing assistant messages for a regenerate', () => {
    const conv = createConversation(ALICE, {});
    appendMessage(conv.id, { role: 'user', content: 'pregunta' });
    appendMessage(conv.id, { role: 'assistant', content: 'respuesta' });
    expect(dropTrailingAssistant(conv.id)).toBe(1);
    expect(getConversation(ALICE, conv.id)!.messages.map(m => m.content)).toEqual(['pregunta']);
    expect(dropTrailingAssistant(conv.id)).toBe(0);
  });

  it('deletes a conversation with its messages, and all of an owner\'s', () => {
    const conv = createConversation(ALICE, {});
    appendMessage(conv.id, { role: 'user', content: 'hola' });
    expect(deleteConversation(ALICE, conv.id)).toBe(true);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM chat_messages').get()).toEqual({ n: 0 });

    createConversation(ALICE, {});
    createConversation(BOB, {});
    expect(deleteConversationsOf(ALICE)).toBe(1);
    expect(listConversations(BOB)).toHaveLength(1);
  });

  it('counts project documents like web content for the save_memory taint', () => {
    const conv = createConversation(ALICE);
    appendMessage(conv.id, { role: 'user', content: 'hola' });
    expect(usedWebContent(conv.id)).toBe(false);
    appendMessage(conv.id, { role: 'assistant', content: 'según el doc…', meta: { documents: [{ id: 1, name: 'a.md' }] } });
    expect(usedWebContent(conv.id)).toBe(true);
  });
});
