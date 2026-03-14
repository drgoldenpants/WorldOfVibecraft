/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT
 */
const os = require('os');
const path = require('path');
const fsp = require('fs').promises;
const { spawn } = require('child_process');

const core = require('../core');
const log = require('../log');
const BLPFile = require('../casc/blp');
const BufferWrapper = require('../buffer');
const ExportHelper = require('../casc/export-helper');
const textureExporter = require('./texture-exporter');

const ensure_file_exists = async (file_path, label) => {
	if (!file_path || file_path.trim().length === 0)
		throw new Error(`${label} is not configured`);

	await fsp.access(file_path);
};

const shell_quote = (value) => {
	const input = String(value ?? '');

	if (process.platform === 'win32')
		return `"${input.replace(/"/g, '\\"')}"`;

	return `'${input.replace(/'/g, `'\\''`)}'`;
};

const apply_template = (template, tokens) => {
	let rendered = template;

	for (const [key, value] of Object.entries(tokens))
		rendered = rendered.replaceAll(`%${key}%`, shell_quote(value));

	return rendered;
};

const load_texture_as_png = async ({ fileDataID = 0, fileName = null, isMPQ = false }) => {
	let data;

	if (isMPQ) {
		const raw_data = core.view.mpq.getFile(fileName);
		if (!raw_data)
			throw new Error('Unable to load MPQ texture: ' + fileName);

		data = new BufferWrapper(Buffer.from(raw_data));
	} else {
		if (!fileDataID)
			throw new Error('A valid fileDataID is required for CASC texture enhancement');

		data = await core.view.casc.getFile(fileDataID);
	}

	return new BLPFile(data);
};

const run_command = async (command, cwd) => {
	return new Promise((resolve, reject) => {
		const child = spawn(command, {
			cwd,
			shell: true,
			env: process.env
		});

		let stdout = '';
		let stderr = '';

		child.stdout.on('data', chunk => stdout += chunk.toString());
		child.stderr.on('data', chunk => stderr += chunk.toString());
		child.on('error', reject);
		child.on('close', code => {
			if (code === 0)
				resolve({ stdout, stderr });
			else
				reject(new Error(`Command exited with code ${code}\n${stderr || stdout}`.trim()));
		});
	});
};

const enhanceTexture = async ({ fileDataID = 0, fileName = null, isMPQ = false, displayName = null }) => {
	const cfg = core.view.config;
	const command_template = cfg.zimageCommandTemplate?.trim();
	const reference_image = cfg.zimageReferenceImage?.trim();

	if (!command_template)
		throw new Error('Z-Image command template is not configured');

	if (!command_template.includes('%INPUT%') || !command_template.includes('%OUTPUT%'))
		throw new Error('Z-Image command template must include %INPUT% and %OUTPUT%');

	await ensure_file_exists(reference_image, 'Z-Image reference image');

	const { fileName: resolved_file_name, fileDataID: resolved_file_data_id } = fileName
		? { fileName, fileDataID }
		: textureExporter.getFileInfoPair(fileDataID);

	const blp = await load_texture_as_png({
		fileDataID: resolved_file_data_id,
		fileName: resolved_file_name,
		isMPQ
	});

	const tmp_dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'wow-export-zimage-'));
	const input_path = path.join(tmp_dir, 'input.png');
	const output_path = ExportHelper.replaceExtension(
		ExportHelper.getExportPath(resolved_file_name),
		`${cfg.zimageOutputSuffix || '.zimage'}.png`
	);

	await fsp.mkdir(path.dirname(output_path), { recursive: true });
	await blp.saveToPNG(input_path, cfg.exportChannelMask);

	const prompt = (cfg.zimagePrompt?.trim().length ?? 0) > 0
		? cfg.zimagePrompt.trim()
		: 'Enhance this game texture while preserving material identity, UV layout, edges, alpha handling, and readability.';

	const cwd = cfg.zimageWorkingDirectory?.trim().length > 0 ? cfg.zimageWorkingDirectory.trim() : process.cwd();
	const command = apply_template(command_template, {
		INPUT: input_path,
		OUTPUT: output_path,
		REFERENCE: reference_image,
		PROMPT: prompt,
		FILE_NAME: resolved_file_name,
		DISPLAY_NAME: displayName ?? path.basename(resolved_file_name, path.extname(resolved_file_name))
	});

	log.write('Starting Z-Image enhancement for %s', resolved_file_name);
	log.write('Z-Image command: %s', command);

	const result = await run_command(command, cwd);
	await fsp.access(output_path);

	log.write('Z-Image enhancement completed for %s', resolved_file_name);
	if (result.stdout.trim().length > 0)
		log.write('Z-Image stdout: %s', result.stdout.trim());
	if (result.stderr.trim().length > 0)
		log.write('Z-Image stderr: %s', result.stderr.trim());

	if (cfg.zimageOpenAfterEnhance)
		nw.Shell.openItem(path.dirname(output_path));

	return output_path;
};

module.exports = { enhanceTexture };
