#pragma once
#include <stdint.h>

//C API of the WebAssembly build of Mesen's NES core.
//
//The build is single-threaded: nothing runs unless the host calls into it, and the host is
//in charge of frame pacing, display, audio output and input.
//
//Strings are UTF-8 and null-terminated. Pointers returned by the API point into the module's
//memory and stay valid until the next call to the API, unless stated otherwise.
//Functions that return an int "ok" value return 1 on success and 0 on failure.

#ifdef __cplusplus
extern "C"
{
#endif

	//--- Lifecycle ------------------------------------------------------------------------------

	//Must be called once, before any other function
	int mesen_init(void);
	void mesen_release(void);

	//Version of the Mesen core, e.g. "2.2.1"
	const char* mesen_get_version(void);

	//--- Files ----------------------------------------------------------------------------------
	//The core keeps its files (battery saves, firmware, HD packs) in an in-memory file system.
	//Paths are relative to the core's home folder, e.g. "Saves/Game.sav" or "Firmware/disksys.rom".

	int mesen_write_file(const char* path, const uint8_t* data, uint32_t size);
	//Returns the file's size (-1 if it doesn't exist). The content is available via mesen_get_result()
	int32_t mesen_read_file(const char* path);
	int mesen_delete_file(const char* path);
	//Lists the files in a folder (recursively), as a newline-separated list of paths. Returns the number of files.
	int32_t mesen_list_files(const char* folder);

	//Buffer that holds the result of the last call that produces data (files, save states, text)
	const uint8_t* mesen_get_result(void);
	uint32_t mesen_get_result_size(void);

	//--- Game -----------------------------------------------------------------------------------

	//Loads a game from memory. The file name's extension is used to detect the file type
	//(.nes, .fds, .unf/.unif, .nsf, .nsfe, .studybox, .qd - or a .zip/.7z archive containing one of them).
	//patchData can be null. Otherwise it is an IPS/UPS/BPS patch that is applied to the game.
	int mesen_load_rom(const uint8_t* data, uint32_t size, const char* fileName, const uint8_t* patchData, uint32_t patchSize);
	//Stops the current game (battery saves are written to the "Saves" folder)
	void mesen_stop(void);
	int mesen_is_running(void);

	//When mesen_load_rom fails because a firmware file is missing (e.g. the FDS BIOS), returns its
	//file name (to be written to the "Firmware" folder before trying again). Returns "" otherwise.
	const char* mesen_get_missing_firmware(void);
	//Expected size (in bytes) of the missing firmware file
	uint32_t mesen_get_missing_firmware_size(void);

	//Information on the current game, as a JSON object
	const char* mesen_get_rom_info(void);

	//Reset button / power button. Applied at the start of the next frame.
	void mesen_reset(void);
	void mesen_power_cycle(void);

	//Writes the battery-backed save data of the current game to the "Saves" folder
	void mesen_save_battery(void);

	//--- Emulation ------------------------------------------------------------------------------

	//Runs the emulation for one video frame. Returns 0 if nothing was run (no game, or paused).
	int mesen_run_frame(void);

	void mesen_set_paused(int paused);
	int mesen_is_paused(void);

	//Frames per second of the current game (60.0988 for NTSC, 50.007 for PAL/Dendy)
	double mesen_get_fps(void);
	uint32_t mesen_get_frame_count(void);

	//--- Video ----------------------------------------------------------------------------------

	//Last frame produced by mesen_run_frame, as 32-bit RGBA pixels (bytes in R, G, B, A order - i.e.
	//what ImageData expects), top row first. The buffer can move and change size whenever a frame is run.
	const uint8_t* mesen_get_frame_buffer(void);
	uint32_t mesen_get_frame_width(void);
	uint32_t mesen_get_frame_height(void);
	//Incremented each time the content of the frame buffer changes
	uint32_t mesen_get_frame_id(void);
	//Width/height ratio the picture should be displayed with (depends on the "aspectRatio" option)
	double mesen_get_aspect_ratio(void);

	//--- Audio ----------------------------------------------------------------------------------

	//Audio produced since the previous call to mesen_run_frame: signed 16-bit stereo samples
	//(left, right, left, right...) at the rate set by the "sampleRate" option (48000 by default).
	const int16_t* mesen_get_audio_buffer(void);
	//Number of stereo sample pairs in the audio buffer
	uint32_t mesen_get_audio_sample_count(void);

	//Optional: tells the core how much audio (in milliseconds) the host currently has queued for
	//playback. When this is reported on every frame, the core adjusts its output rate slightly
	//(by up to ~0.3%) to keep that amount close to the "audioLatency" option, which avoids crackling
	//caused by the mismatch between the console's frame rate and the display/audio clocks.
	//Call with a negative value to turn this off.
	void mesen_set_audio_queue_ms(double queuedMs);

	//--- Input ----------------------------------------------------------------------------------

	//Standard controllers. port: 0 to 3 (ports 2 and 3 need a 4-player adapter, which is enabled
	//automatically for the games that support one)
	enum MesenButton
	{
		MESEN_BUTTON_A = 0x001,
		MESEN_BUTTON_B = 0x002,
		MESEN_BUTTON_SELECT = 0x004,
		MESEN_BUTTON_START = 0x008,
		MESEN_BUTTON_UP = 0x010,
		MESEN_BUTTON_DOWN = 0x020,
		MESEN_BUTTON_LEFT = 0x040,
		MESEN_BUTTON_RIGHT = 0x080,
		MESEN_BUTTON_TURBO_A = 0x100,
		MESEN_BUTTON_TURBO_B = 0x200,
		//Microphone of the Famicom's 2nd controller
		MESEN_BUTTON_MICROPHONE = 0x400
	};

	//Sets the state of all the buttons of a controller (a combination of MesenButton values)
	void mesen_set_controller(uint32_t port, uint32_t buttons);

	//Zapper (light gun). x and y are the position on the picture, from 0.0 (left/top) to 1.0 (right/bottom).
	//Negative values mean the gun points away from the screen. The Zapper is connected automatically
	//for the games that are known to use it.
	void mesen_set_zapper(double x, double y, int trigger);

	//Famicom Disk System / VS System / barcode readers
	enum MesenAction
	{
		MESEN_ACTION_FDS_SWITCH_SIDE = 0,
		MESEN_ACTION_FDS_EJECT = 1,
		//param: 0-based index of the disk side to insert
		MESEN_ACTION_FDS_INSERT_DISK = 2,
		MESEN_ACTION_FDS_INSERT_NEXT_DISK = 3,
		//param: 0-based coin slot (0 to 3)
		MESEN_ACTION_VS_INSERT_COIN = 4,
		//param: 0 or 1 (service button of the main/sub system). Press, then release.
		MESEN_ACTION_VS_SERVICE_BUTTON_DOWN = 5,
		MESEN_ACTION_VS_SERVICE_BUTTON_UP = 6
	};
	int mesen_do_action(int action, uint32_t param);
	//Datach / Barcode Battler barcode readers. digits: e.g. "4902425543130"
	int mesen_input_barcode(const char* digits);

	//--- Save states ----------------------------------------------------------------------------

	//Returns the save state's size (0 on failure). The data is available via mesen_get_result()
	uint32_t mesen_save_state(void);
	int mesen_load_state(const uint8_t* data, uint32_t size);

	//--- Rewind ---------------------------------------------------------------------------------
	//Requires the "rewindBufferSize" option to be set (before loading a game).
	//While rewinding, mesen_run_frame plays the game (video and audio) backwards.

	void mesen_set_rewinding(int rewinding);
	int mesen_is_rewinding(void);

	//--- Cheats ---------------------------------------------------------------------------------

	enum MesenCheatType
	{
		//e.g. "SXIOPO"
		MESEN_CHEAT_GAME_GENIE = 0,
		//e.g. "74C9E5D3"
		MESEN_CHEAT_PRO_ACTION_ROCKY = 1,
		//"address:value" or "address:value:compare" in hexadecimal, e.g. "00F5:09"
		MESEN_CHEAT_CUSTOM = 2
	};
	//Returns 0 if the code is not valid
	int mesen_add_cheat(int type, const char* code);
	void mesen_clear_cheats(void);

	//--- NSF player -----------------------------------------------------------------------------

	//Track info for .nsf/.nsfe files, as a JSON object ("{}" when the current game is not a music file)
	const char* mesen_get_audio_track_info(void);
	void mesen_select_audio_track(uint32_t track);

	//--- Options --------------------------------------------------------------------------------
	//All options are numbers (booleans are 0/1). mesen_list_options returns the list of names, with
	//their current values, as a JSON object. See the README for the description of each option.
	//Options can be changed at any time, but some only take effect when a game is loaded or power cycled.

	int mesen_set_option(const char* name, double value);
	//Returns NaN if the option doesn't exist
	double mesen_get_option(const char* name);
	const char* mesen_list_options(void);

	//Sets the palette: 64 colors (one per NES color), or 512 colors (64 colors for each of the
	//8 color emphasis combinations). Colors are 0xRRGGBB values. Returns 0 if count is invalid.
	int mesen_set_palette(const uint32_t* colors, uint32_t count);

	//--- Messages -------------------------------------------------------------------------------

	//Returns the next pending message produced by the core ("Game loaded", errors, etc.),
	//or null when there are none. Up to 32 messages are kept.
	const char* mesen_pop_message(void);
	//Returns the core's log (details on the loaded game, warnings, etc.)
	const char* mesen_get_log(void);

	//--- Testing --------------------------------------------------------------------------------

	//Runs a recorded test (.mtp file created by the desktop version, e.g. from the MesenTests repository)
	//on a separate emulator instance and compares each frame to the recording.
	//path: file previously written with mesen_write_file
	//Returns 1 if the test passed, 2 if it passed with warnings (some frames differ, but not the last one),
	//0 if it failed or could not be run.
	int mesen_run_recorded_test(const char* path);

#ifdef __cplusplus
}
#endif
