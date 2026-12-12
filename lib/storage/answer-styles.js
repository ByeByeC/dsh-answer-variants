import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { DomainError } from "../domain/model.js";
import { VersionRepository } from "./version-repository.js";
const BUILTINS = [
    { id: 'default', name: '默认', instruction: '', version: 1, builtin: true },
    { id: 'brief', name: '简洁', instruction: '回答尽量简洁，直接给结论。', version: 1, builtin: true },
    { id: 'analysis', name: '展开分析', instruction: '先给结论，再说明关键依据与取舍。', version: 1, builtin: true },
];
function invalid(message) { throw new DomainError('INVALID_STATE', message); }
function requiredText(value, label, max) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
        invalid(`${label}不能为空，最多 ${max} 字`);
    return value.trim();
}
/** Host-owned preferences, kept outside the conversation catalog. */
export class AnswerStyleRepository {
    file;
    locks;
    constructor(root) {
        this.file = path.join(path.resolve(root), 'settings', 'answer-styles.json');
        this.locks = new VersionRepository({ root: path.dirname(this.file) });
    }
    async read() {
        let raw;
        try {
            raw = await readFile(this.file, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT') {
                return { schemaVersion: 1, revision: 0, defaultStyleId: 'default', styles: structuredClone(BUILTINS) };
            }
            throw error;
        }
        try {
            const value = JSON.parse(raw);
            if (value.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
                !Array.isArray(value.styles) || value.styles.length < 3 || value.styles.length > 35)
                throw new Error('invalid settings header');
            const ids = new Set();
            const names = new Set();
            for (const style of value.styles) {
                if (!style || typeof style.id !== 'string' || typeof style.builtin !== 'boolean' ||
                    typeof style.name !== 'string' || !style.name.trim() || style.name.length > 60 ||
                    typeof style.instruction !== 'string' || style.instruction.length > 8000 ||
                    !Number.isSafeInteger(style.version) || style.version < 1 || ids.has(style.id) ||
                    names.has(style.name.toLowerCase()))
                    throw new Error('invalid or duplicate style');
                const builtin = BUILTINS.find((entry) => entry.id === style.id);
                if (builtin) {
                    if (style.name !== builtin.name || style.instruction !== builtin.instruction || style.version !== builtin.version || !style.builtin)
                        throw new Error('builtin style changed');
                }
                else if (style.builtin || !/^style-[a-f0-9-]+$/.test(style.id) || !style.instruction.trim())
                    throw new Error('invalid custom style');
                ids.add(style.id);
                names.add(style.name.toLowerCase());
            }
            if (!BUILTINS.every((style) => ids.has(style.id)) || !ids.has(value.defaultStyleId))
                throw new Error('missing selected style');
            return value;
        }
        catch {
            throw new DomainError('RECOVERY_REQUIRED', '回答风格配置损坏，已保留原文件，请恢复备份后再试');
        }
    }
    async update(input) {
        const release = await this.locks.acquireWriter('answer-styles');
        try {
            const current = await this.read();
            if (!Number.isSafeInteger(input.expectedRevision))
                invalid('缺少风格配置版本');
            if (input.expectedRevision !== current.revision)
                throw new DomainError('REVISION_MISMATCH', '回答风格已在其它页面更新，请重新打开后再试');
            const next = structuredClone(current);
            const existing = next.styles.find((style) => style.id === input.id);
            if (input.action === 'select') {
                if (!existing)
                    throw new DomainError('NOT_FOUND', '回答风格不存在');
                next.defaultStyleId = existing.id;
            }
            else if (input.action === 'delete') {
                if (!existing)
                    throw new DomainError('NOT_FOUND', '回答风格不存在');
                if (existing.builtin)
                    invalid('内置风格不能删除');
                next.styles = next.styles.filter((style) => style.id !== existing.id);
                if (next.defaultStyleId === existing.id)
                    next.defaultStyleId = 'default';
            }
            else if (input.action === 'save') {
                if (input.id !== undefined && !existing)
                    throw new DomainError('NOT_FOUND', '回答风格不存在');
                if (existing?.builtin)
                    invalid('内置风格请另存为新的风格');
                const name = requiredText(input.name, '风格名称', 60);
                const instruction = requiredText(input.instruction, '回答要求', 8000);
                if (next.styles.some((style) => style.id !== existing?.id && style.name.toLowerCase() === name.toLowerCase())) {
                    throw new DomainError('OPERATION_CONFLICT', '这个风格名称已存在');
                }
                if (!existing && next.styles.length >= 35)
                    invalid('最多保存 32 个自定义风格');
                const saved = { id: existing?.id ?? `style-${randomUUID()}`, name, instruction, version: (existing?.version ?? 0) + 1, builtin: false };
                next.styles = existing ? next.styles.map((style) => style.id === saved.id ? saved : style) : [...next.styles, saved];
                // Saving and choosing a default are independent actions.
            }
            else
                invalid('未知的风格配置操作');
            next.revision += 1;
            await this.write(next);
            return next;
        }
        finally {
            await release();
        }
    }
    async write(value) {
        const dir = path.dirname(this.file);
        await mkdir(dir, { recursive: true });
        const temporary = `${this.file}.tmp-${randomUUID()}`;
        try {
            const handle = await open(temporary, 'wx', 0o600);
            try {
                await handle.writeFile(JSON.stringify(value, null, 2) + '\n');
                await handle.sync();
            }
            finally {
                await handle.close();
            }
            await rename(temporary, this.file);
            const directory = await open(dir, 'r');
            try {
                await directory.sync();
            }
            finally {
                await directory.close();
            }
        }
        finally {
            await unlink(temporary).catch(() => undefined);
        }
    }
}
