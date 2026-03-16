import {InputFile} from "../fileHandlers/inputFile";
import {Sprite} from "./sprite";
import {g_resources} from "../resources";
import {Log} from "../log";
import {Client} from "../client";
import {GameFeature} from "../constants/const";
import {Size} from "../structures/size";
import {OutputFile} from "../fileHandlers/outputFile";

export class SpriteManager {
    public static SPRITE_SIZE = 32;
    public static SPRITE_DATA_SIZE = SpriteManager.SPRITE_SIZE * SpriteManager.SPRITE_SIZE * 4;

    private m_signature = 0;
    private m_sprites: Sprite[] = [];

    // Lazy-load support: keep the raw file + offset table, decode on demand
    private m_sprFile: InputFile | null = null;
    private m_sprOffsets: number[] = [];   // index = sprite id, value = byte offset in file

    constructor(public m_client: Client) {

    }

    async loadSprFromUrl(url: string): Promise<boolean> {
        let fin: InputFile = await g_resources.openUrl(url);
        return this.loadSpr(fin);
    }

    /**
     * Lazy load: reads only the offset table (O(n) U32 reads), sprite pixel
     * data is decoded on the first call to getSprite(id)   .
     */
    loadSpr(spritesFile: InputFile): boolean {
        this.m_signature = 0;
        this.m_sprites = [];
        this.m_sprOffsets = [];
        this.m_sprFile = null;
        
        this.m_signature = spritesFile.getU32();
        const spritesCount = this.m_client.getFeature(GameFeature.GameSpritesU32)
            ? spritesFile.getU32()
            : spritesFile.getU16();
        const spritesOffset = spritesFile.tell();

        // Fast sequential bulk read via DataView — safe for any alignment
        const dv = spritesFile.data.m_buffer as DataView;
        // m_sprOffsets[0] unused; ids start at 1
        this.m_sprOffsets = new Array(spritesCount + 1);
        this.m_sprOffsets[0] = 0;
        for (let id = 1; id <= spritesCount; id++) {
            this.m_sprOffsets[id] = dv.getUint32(spritesOffset + (id - 1) * 4, true);
        }

        this.m_sprFile = spritesFile;
        return true;
    }

    /** Decode and cache a single sprite on first access */
    private decodeSpriteById(id: number): Sprite | undefined {
        const address = this.m_sprOffsets[id];
        if (!address || !this.m_sprFile) return undefined;

        this.m_sprFile.seek(address);
        const sprite = new Sprite(new Size(SpriteManager.SPRITE_SIZE, SpriteManager.SPRITE_SIZE));
        sprite.readFromSpr(this.m_sprFile, this.m_client);
        this.m_sprites[id] = sprite;
        return sprite;
    }

    saveSpr(): OutputFile {
        const spritesFile = new OutputFile();

        spritesFile.addU32(this.m_signature);
        if (this.m_client.getFeature(GameFeature.GameSpritesU32))
            spritesFile.addU32(this.getSpritesCount());
        else
            spritesFile.addU16(this.getSpritesCount());

        const spritesOffset = spritesFile.tell();
        for(let i = 0; i < this.m_sprites.length; i++) {
            spritesFile.addU32(0);
        }

        for(let i = 0; i < this.m_sprites.length; i++) {
            if (this.m_sprites[i]) {
                const sprite = this.m_sprites[i];

                const spriteAddress = spritesFile.tell();
                spritesFile.setU32(spritesOffset + 4 * i, spriteAddress);

                sprite.writeToSpr(spritesFile, this.m_client);
            }
        }

        return spritesFile;
    }

    getSignature(): number {
        return this.m_signature;
    }

    setSignature(value: number) {
        return this.m_signature = value;
    }

    getSprites(): Sprite[] {
        return this.m_sprites;
    }

    getSprite(index: number): Sprite {
        // Decode lazily on first access
        if (!this.m_sprites[index] && this.m_sprOffsets[index]) {
            this.decodeSpriteById(index);
        }
        return this.m_sprites[index];
    }

    getSpritesCount(): number {
        // Use the offset table length (true count) rather than the lazy-decoded cache
        return this.m_sprOffsets.length > 1 ? this.m_sprOffsets.length - 1 : this.m_sprites.length;
    }

}
