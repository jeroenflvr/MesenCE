#include "pch.h"
#include <cmath>
#include <filesystem>
#include "MesenWasm.h"
#include "Core/Shared/Emulator.h"
#include "Core/Shared/EmuSettings.h"
#include "Core/Shared/KeyManager.h"
#include "Core/Shared/MessageManager.h"
#include "Core/Shared/NotificationManager.h"
#include "Core/Shared/RecordedRomTest.h"
#include "Core/Shared/SaveStateManager.h"
#include "Core/Shared/RewindManager.h"
#include "Core/Shared/CheatManager.h"
#include "Core/Shared/FirmwareHelper.h"
#include "Core/Shared/BaseControlManager.h"
#include "Core/Shared/BatteryManager.h"
#include "Core/Shared/SystemActionManager.h"
#include "Core/Shared/RenderedFrame.h"
#include "Core/Shared/Audio/SoundMixer.h"
#include "Core/Shared/Audio/AudioPlayerHud.h"
#include "Core/Shared/Video/VideoDecoder.h"
#include "Core/Shared/Video/VideoRenderer.h"
#include "Core/Shared/Interfaces/IAudioDevice.h"
#include "Core/Shared/Interfaces/IRenderingDevice.h"
#include "Core/Shared/Interfaces/IKeyManager.h"
#include "Core/Shared/Interfaces/IMessageManager.h"
#include "Core/Shared/Interfaces/IBarcodeReader.h"
#include "Core/Shared/Interfaces/INotificationListener.h"
#include "Core/NES/NesConsole.h"
#include "Core/NES/BaseMapper.h"
#include "Core/NES/Mappers/FDS/Fds.h"
#include "Utilities/ArchiveReader.h"
#include "Utilities/FolderUtilities.h"
#include "Utilities/HexUtilities.h"
#include "Utilities/VirtualFile.h"
#include "Utilities/magic_enum.hpp"

#ifdef __EMSCRIPTEN__
	#include <emscripten/emscripten.h>
	#define MESEN_API EMSCRIPTEN_KEEPALIVE
#else
	#define MESEN_API __attribute__((visibility("default")))
#endif

namespace fs = std::filesystem;

namespace
{
	constexpr const char* HomeFolder = "/mesen";

	//Key codes used to map the host's input to the core's controllers
	constexpr uint16_t FirstControllerKey = 0x10;
	constexpr uint16_t KeysPerController = 0x10;
	constexpr uint16_t ControllerButtonCount = 11;
	constexpr uint16_t ControllerCount = 4;
	constexpr uint16_t ZapperTriggerKey = 0x100;
	constexpr uint16_t ZapperOffscreenKey = 0x101;
	constexpr uint16_t KeyCount = 0x110;

	//Stores the last frame, converted to the RGBA byte order used by ImageData/WebGL
	class WasmRenderer final : public IRenderingDevice
	{
	private:
		Emulator* _emu = nullptr;
		vector<uint32_t> _buffer;
		uint32_t _width = 256;
		uint32_t _height = 240;
		uint32_t _frameId = 0;

	public:
		WasmRenderer(Emulator* emu)
		{
			_emu = emu;
			ClearFrame();
			_emu->GetVideoRenderer()->RegisterRenderingDevice(this);
		}

		~WasmRenderer()
		{
			_emu->GetVideoRenderer()->UnregisterRenderingDevice(this);
		}

		void UpdateFrame(RenderedFrame& frame) override
		{
			uint32_t pixelCount = frame.Width * frame.Height;
			_width = frame.Width;
			_height = frame.Height;
			_buffer.resize(pixelCount);

			//Core output is 0xAARRGGBB, convert to 0xFFBBGGRR (R, G, B, A when read as bytes)
			uint32_t* src = (uint32_t*)frame.FrameBuffer;
			uint32_t* dst = _buffer.data();
			for(uint32_t i = 0; i < pixelCount; i++) {
				uint32_t color = src[i];
				dst[i] = 0xFF000000 | ((color & 0xFF) << 16) | (color & 0xFF00) | ((color >> 16) & 0xFF);
			}
			_frameId++;
		}

		void ClearFrame() override
		{
			_buffer.assign(_width * _height, 0xFF000000);
			_frameId++;
		}

		void Render(RenderSurfaceInfo& emuHud, RenderSurfaceInfo& scriptHud) override {}
		void Reset() override {}
		void SetFullscreenMode(FullscreenSettings settings) override {}

		const uint8_t* GetBuffer() { return (const uint8_t*)_buffer.data(); }
		uint32_t GetWidth() { return _width; }
		uint32_t GetHeight() { return _height; }
		uint32_t GetFrameId() { return _frameId; }
	};

	//Collects the audio produced while running a frame
	class WasmAudioDevice final : public IAudioDevice
	{
	private:
		Emulator* _emu = nullptr;
		vector<int16_t> _buffer;
		double _averageQueueMs = 0;

	public:
		WasmAudioDevice(Emulator* emu)
		{
			_emu = emu;
			_buffer.reserve(0x4000);
			_emu->GetSoundMixer()->RegisterAudioDevice(this);
		}

		~WasmAudioDevice()
		{
			_emu->GetSoundMixer()->RegisterAudioDevice(nullptr);
		}

		void PlayBuffer(int16_t* soundBuffer, uint32_t sampleCount, uint32_t sampleRate, bool isStereo) override
		{
			if(isStereo) {
				_buffer.insert(_buffer.end(), soundBuffer, soundBuffer + sampleCount * 2);
			} else {
				for(uint32_t i = 0; i < sampleCount; i++) {
					_buffer.push_back(soundBuffer[i]);
					_buffer.push_back(soundBuffer[i]);
				}
			}
		}

		void Stop() override { _buffer.clear(); }
		void Pause() override {}
		void ProcessEndOfFrame() override {}

		string GetAvailableDevices() override { return ""; }
		void SetAudioDevice(string deviceName) override {}

		AudioStatistics GetStatistics() override
		{
			//The core uses the average latency to slightly adjust its output rate (dynamic rate control)
			AudioStatistics stats;
			stats.AverageLatency = _averageQueueMs;
			return stats;
		}

		void SetQueueSize(double queuedMs)
		{
			if(queuedMs < 0) {
				_averageQueueMs = 0;
			} else if(_averageQueueMs <= 0) {
				_averageQueueMs = std::max(queuedMs, 0.001);
			} else {
				//Smooth out the value over ~1/2 second
				_averageQueueMs = std::max(_averageQueueMs + (queuedMs - _averageQueueMs) / 30, 0.001);
			}
		}

		void Clear() { _buffer.clear(); }
		const int16_t* GetBuffer() { return _buffer.data(); }
		uint32_t GetSampleCount() { return (uint32_t)_buffer.size() / 2; }
	};

	class WasmKeyManager final : public IKeyManager
	{
	private:
		bool _keyState[KeyCount] = {};

	public:
		void RefreshState() override {}
		void UpdateDevices() override {}
		bool IsMouseButtonPressed(MouseButton button) override { return false; }
		bool IsKeyPressed(uint16_t keyCode) override { return keyCode < KeyCount && _keyState[keyCode]; }
		vector<uint16_t> GetPressedKeys() override { return {}; }
		string GetKeyName(uint16_t keyCode) override { return ""; }
		uint16_t GetKeyCode(string keyName) override { return 0; }

		bool SetKeyState(uint16_t scanCode, bool state) override
		{
			if(scanCode < KeyCount && _keyState[scanCode] != state) {
				_keyState[scanCode] = state;
				return true;
			}
			return false;
		}

		void ResetKeyState() override { memset(_keyState, 0, sizeof(_keyState)); }
		void SetDisabled(bool disabled) override {}
	};

	class WasmMessageManager final : public IMessageManager
	{
	private:
		std::deque<string> _messages;

	public:
		void DisplayMessage(string title, string message) override
		{
			if(_messages.size() >= 32) {
				_messages.pop_front();
			}
			_messages.push_back(title.empty() ? message : ("[" + title + "] " + message));
		}

		bool Pop(string& message)
		{
			if(_messages.empty()) {
				return false;
			}
			message = _messages.front();
			_messages.pop_front();
			return true;
		}
	};

	class WasmNotificationListener final : public INotificationListener
	{
	public:
		string MissingFirmware;
		uint32_t MissingFirmwareSize = 0;

		void ProcessNotification(ConsoleNotificationType type, void* parameter) override
		{
			if(type == ConsoleNotificationType::MissingFirmware) {
				MissingFirmwareMessage* msg = (MissingFirmwareMessage*)parameter;
				MissingFirmware = msg->Filename;
				MissingFirmwareSize = msg->Size;
			}
		}
	};

	unique_ptr<Emulator> _emu;
	WasmRenderer* _renderer = nullptr;
	WasmAudioDevice* _audio = nullptr;
	WasmKeyManager _keyManager;
	WasmMessageManager _messageManager;
	shared_ptr<WasmNotificationListener> _listener;

	vector<uint8_t> _result;
	string _text;
	vector<CheatCode> _cheats;

	//Default NES palette (same as the desktop version's default)
	// clang-format off
	constexpr uint32_t DefaultPalette[64] = {
		0x666666, 0x002A88, 0x1412A7, 0x3B00A4, 0x5C007E, 0x6E0040, 0x6C0600, 0x561D00,
		0x333500, 0x0B4800, 0x005200, 0x004F08, 0x00404D, 0x000000, 0x000000, 0x000000,
		0xADADAD, 0x155FD9, 0x4240FF, 0x7527FE, 0xA01ACC, 0xB71E7B, 0xB53120, 0x994E00,
		0x6B6D00, 0x388700, 0x0C9300, 0x008F32, 0x007C8D, 0x000000, 0x000000, 0x000000,
		0xFFFEFF, 0x64B0FF, 0x9290FF, 0xC676FF, 0xF36AFF, 0xFE6ECC, 0xFE8170, 0xEA9E22,
		0xBCBE00, 0x88D800, 0x5CE430, 0x45E082, 0x48CDDE, 0x4F4F4F, 0x000000, 0x000000,
		0xFFFEFF, 0xC0DFFF, 0xD3D2FF, 0xE8C8FF, 0xFBC2FF, 0xFEC4EA, 0xFECCC5, 0xF7D8A5,
		0xE4E594, 0xCFEF96, 0xBDF4AB, 0xB3F3CC, 0xB5EBF2, 0xB8B8B8, 0x000000, 0x000000
	};
	// clang-format on

	NesConfig& Nes()
	{
		return _emu->GetSettings()->GetNesConfig();
	}

	VideoConfig& Video()
	{
		return _emu->GetSettings()->GetVideoConfig();
	}

	AudioConfig& Audio()
	{
		return _emu->GetSettings()->GetAudioConfig();
	}

	EmulationConfig& Emulation()
	{
		return _emu->GetSettings()->GetEmulationConfig();
	}

	PreferencesConfig& Preferences()
	{
		return _emu->GetSettings()->GetPreferences();
	}

	KeyMappingSet GetControllerKeys(uint32_t controller)
	{
		uint16_t firstKey = FirstControllerKey + controller * KeysPerController;
		KeyMappingSet keys;
		keys.Mapping1.A = firstKey;
		keys.Mapping1.B = firstKey + 1;
		keys.Mapping1.Select = firstKey + 2;
		keys.Mapping1.Start = firstKey + 3;
		keys.Mapping1.Up = firstKey + 4;
		keys.Mapping1.Down = firstKey + 5;
		keys.Mapping1.Left = firstKey + 6;
		keys.Mapping1.Right = firstKey + 7;
		keys.Mapping1.TurboA = firstKey + 8;
		keys.Mapping1.TurboB = firstKey + 9;
		keys.Mapping1.GenericKey1 = firstKey + 10;
		keys.Mapping1.CustomKeys[0] = ZapperTriggerKey;
		keys.Mapping1.CustomKeys[1] = ZapperOffscreenKey;
		keys.TurboSpeed = 2;
		return keys;
	}

	void ApplyDefaultSettings()
	{
		EmuSettings* settings = _emu->GetSettings();

		//Defaults match the desktop version's, except for the features that write files on their own
		//(auto save states, recent games) or use memory in the background (rewind), which are turned off.
		NesConfig nes;
		nes.Port1.Type = ControllerType::NesController;
		nes.Port1.Keys = GetControllerKeys(0);
		nes.Port2.Type = ControllerType::NesController;
		nes.Port2.Keys = GetControllerKeys(1);
		nes.ExpPort.Keys = GetControllerKeys(2);
		for(uint32_t i = 0; i < 4; i++) {
			//Four Score: controllers 1 to 4
			nes.Port1SubPorts[i].Type = ControllerType::NesController;
			nes.Port1SubPorts[i].Keys = GetControllerKeys(i);
			//Famicom 4-player adapters: controllers 3 and 4 are connected to the expansion port
			nes.ExpPortSubPorts[i].Type = i < 2 ? ControllerType::NesController : ControllerType::None;
			nes.ExpPortSubPorts[i].Keys = GetControllerKeys(i < 2 ? i + 2 : i);
		}
		nes.RamPowerOnState = RamState::AllZeros;
		for(uint32_t i = 0; i < 11; i++) {
			nes.ChannelVolumes[i] = 100;
		}
		nes.StereoDelay = 15;
		nes.StereoPanningAngle = 15;
		nes.StereoCombFilterDelay = 5;
		nes.StereoCombFilterStrength = 100;
		for(uint32_t i = 0; i < 64; i++) {
			nes.UserPalette[i] = 0xFF000000 | DefaultPalette[i];
		}
		settings->SetNesConfig(nes);

		VideoConfig video;
		video.NtscYFilterLength = 0;
		video.NtscIFilterLength = 0.5;
		video.NtscQFilterLength = 0.5;
		settings->SetVideoConfig(video);

		AudioConfig audio;
		audio.SampleRate = 48000;
		audio.AudioLatency = 60;
		audio.ReverbStrength = 5;
		audio.ReverbDelay = 10;
		settings->SetAudioConfig(audio);

		PreferencesConfig prefs;
		prefs.DisableGameSelectionScreen = true;
		prefs.AutoSaveStateDelay = 0;
		prefs.RewindBufferSize = 0;
		settings->SetPreferences(prefs);
	}

	//--- Options -----------------------------------------------------------------------------

	struct Option
	{
		const char* Name;
		double (*Get)();
		void (*Set)(double);
	};

	template<typename T>
	T ToRange(double value, double min, double max)
	{
		if(!(value >= min)) {
			value = min;
		} else if(value > max) {
			value = max;
		}
		return (T)value;
	}

	// clang-format off
	#define OPT_BOOL(name, field) { name, []() -> double { return (field) ? 1 : 0; }, [](double v) { field = v != 0; } }
	#define OPT_INV_BOOL(name, field) { name, []() -> double { return (field) ? 0 : 1; }, [](double v) { field = v == 0; } }
	#define OPT_NUM(name, field, type, min, max) { name, []() -> double { return (double)(field); }, [](double v) { field = ToRange<type>(v, min, max); } }
	#define OPT_ENUM(name, field, type, max) { name, []() -> double { return (double)(field); }, [](double v) { field = (type)ToRange<int>(v, 0, (int)(max)); } }
	//Stored as an unsigned value in the core, but used as a signed value (-100 to 100)
	#define OPT_PAN(name, field) { name, []() -> double { return (double)(int32_t)(field); }, [](double v) { field = (uint32_t)ToRange<int32_t>(v, -100, 100); } }
	//Stored as a ratio in the core, exposed as a percentage (like in the desktop version's UI)
	#define OPT_PERCENT(name, field, min, max) { name, []() -> double { return std::round((field) * 100); }, [](double v) { field = ToRange<double>(v, min, max) / 100; } }

	const Option _options[] = {
		//General
		OPT_ENUM("region", Nes().Region, ConsoleRegion, ConsoleRegion::Dendy),
		OPT_ENUM("consoleType", Nes().ConsoleType, NesConsoleType, NesConsoleType::Hvc101),
		OPT_ENUM("ramPowerOnState", Nes().RamPowerOnState, RamState, RamState::AllOnes),
		OPT_BOOL("randomizeMapperPowerOnState", Nes().RandomizeMapperPowerOnState),
		OPT_BOOL("randomizeCpuPpuAlignment", Nes().RandomizeCpuPpuAlignment),
		OPT_BOOL("disableGameDatabase", Nes().DisableGameDatabase),
		OPT_BOOL("autoConfigureInput", Nes().AutoConfigureInput),
		OPT_BOOL("allowInvalidInput", Nes().AllowInvalidInput),
		OPT_NUM("lightDetectionRadius", Nes().LightDetectionRadius, uint32_t, 0, 3),
		OPT_BOOL("enableHdPacks", Nes().EnableHdPacks),
		OPT_BOOL("fdsAutoLoadDisk", Nes().FdsAutoLoadDisk),
		OPT_BOOL("fdsAutoInsertDisk", Nes().FdsAutoInsertDisk),
		OPT_BOOL("disableFlashSaves", Nes().DisableFlashSaves),
		OPT_BOOL("disableGameGenieBusConflicts", Nes().DisableGameGenieBusConflicts),

		//Emulation
		OPT_NUM("emulationSpeed", Emulation().EmulationSpeed, uint32_t, 1, 5000),
		OPT_NUM("runAheadFrames", Emulation().RunAheadFrames, uint32_t, 0, 10),
		OPT_NUM("rewindBufferSize", Preferences().RewindBufferSize, uint32_t, 0, 2000),
		OPT_NUM("ppuExtraScanlinesBeforeNmi", Nes().PpuExtraScanlinesBeforeNmi, uint32_t, 0, 1000),
		OPT_NUM("ppuExtraScanlinesAfterNmi", Nes().PpuExtraScanlinesAfterNmi, uint32_t, 0, 1000),
		OPT_BOOL("enableOamDecay", Nes().EnableOamDecay),
		OPT_BOOL("enablePpuOamRowCorruption", Nes().EnablePpuOamRowCorruption),
		OPT_BOOL("enablePpuSpriteEvalBug", Nes().EnablePpuSpriteEvalBug),
		OPT_BOOL("disableOamAddrBug", Nes().DisableOamAddrBug),
		OPT_BOOL("disablePaletteRead", Nes().DisablePaletteRead),
		OPT_BOOL("disablePpu2004Reads", Nes().DisablePpu2004Reads),
		OPT_BOOL("enablePpu2000ScrollGlitch", Nes().EnablePpu2000ScrollGlitch),
		OPT_BOOL("enablePpu2006ScrollGlitch", Nes().EnablePpu2006ScrollGlitch),
		OPT_BOOL("restrictPpuAccessOnFirstFrame", Nes().RestrictPpuAccessOnFirstFrame),
		OPT_BOOL("enableDmcSampleDuplicationGlitch", Nes().EnableDmcSampleDuplicationGlitch),
		OPT_BOOL("disablePpuReset", Nes().DisablePpuReset),

		//Video
		OPT_ENUM("videoFilter", Video().VideoFilter, VideoFilterType, VideoFilterType::Prescale10x),
		OPT_ENUM("aspectRatio", Video().AspectRatio, VideoAspectRatio, VideoAspectRatio::Custom),
		OPT_NUM("customAspectRatio", Video().CustomAspectRatio, double, 0.1, 5.0),
		{ "screenRotation", []() -> double { return Video().ScreenRotation; }, [](double v) { Video().ScreenRotation = (ToRange<uint32_t>(v, 0, 270) / 90) * 90; } },
		OPT_BOOL("integerFpsMode", Video().IntegerFpsMode),
		OPT_PERCENT("brightness", Video().Brightness, -100, 100),
		OPT_PERCENT("contrast", Video().Contrast, -100, 100),
		OPT_PERCENT("hue", Video().Hue, -100, 100),
		OPT_PERCENT("saturation", Video().Saturation, -100, 100),
		OPT_PERCENT("scanlineIntensity", Video().ScanlineIntensity, 0, 100),
		OPT_PERCENT("ntscArtifacts", Video().NtscArtifacts, -100, 100),
		OPT_PERCENT("ntscBleed", Video().NtscBleed, -100, 100),
		OPT_PERCENT("ntscFringing", Video().NtscFringing, -100, 100),
		OPT_PERCENT("ntscGamma", Video().NtscGamma, -100, 100),
		OPT_PERCENT("ntscResolution", Video().NtscResolution, -100, 100),
		OPT_PERCENT("ntscSharpness", Video().NtscSharpness, -100, 100),
		OPT_BOOL("ntscMergeFields", Video().NtscMergeFields),
		OPT_ENUM("ntscScale", Video().NtscScale, NtscBisqwitFilterScale, NtscBisqwitFilterScale::_8x),
		OPT_PERCENT("ntscYFilterLength", Video().NtscYFilterLength, -50, 400),
		OPT_PERCENT("ntscIFilterLength", Video().NtscIFilterLength, 0, 400),
		OPT_PERCENT("ntscQFilterLength", Video().NtscQFilterLength, 0, 400),
		OPT_INV_BOOL("disableSprites", Nes().SpritesEnabled),
		OPT_INV_BOOL("disableBackground", Nes().BackgroundEnabled),
		OPT_BOOL("forceBackgroundFirstColumn", Nes().ForceBackgroundFirstColumn),
		OPT_BOOL("forceSpritesFirstColumn", Nes().ForceSpritesFirstColumn),
		OPT_BOOL("removeSpriteLimit", Nes().RemoveSpriteLimit),
		OPT_BOOL("adaptiveSpriteLimit", Nes().AdaptiveSpriteLimit),
		OPT_BOOL("enablePalBorders", Nes().EnablePalBorders),
		OPT_BOOL("useCustomVsPalette", Nes().UseCustomVsPalette),
		OPT_NUM("overscanLeft", Nes().NtscOverscan.Left, uint32_t, 0, 100),
		OPT_NUM("overscanRight", Nes().NtscOverscan.Right, uint32_t, 0, 100),
		OPT_NUM("overscanTop", Nes().NtscOverscan.Top, uint32_t, 0, 100),
		OPT_NUM("overscanBottom", Nes().NtscOverscan.Bottom, uint32_t, 0, 100),
		OPT_NUM("palOverscanLeft", Nes().PalOverscan.Left, uint32_t, 0, 100),
		OPT_NUM("palOverscanRight", Nes().PalOverscan.Right, uint32_t, 0, 100),
		OPT_NUM("palOverscanTop", Nes().PalOverscan.Top, uint32_t, 0, 100),
		OPT_NUM("palOverscanBottom", Nes().PalOverscan.Bottom, uint32_t, 0, 100),

		//Audio
		OPT_BOOL("enableAudio", Audio().EnableAudio),
		OPT_NUM("sampleRate", Audio().SampleRate, uint32_t, 8000, 192000),
		OPT_NUM("masterVolume", Audio().MasterVolume, uint32_t, 0, 100),
		OPT_NUM("audioLatency", Audio().AudioLatency, uint32_t, 15, 300),
		OPT_BOOL("disableDynamicSampleRate", Audio().DisableDynamicSampleRate),
		OPT_NUM("volumeSquare1", Nes().ChannelVolumes[0], uint32_t, 0, 100),
		OPT_NUM("volumeSquare2", Nes().ChannelVolumes[1], uint32_t, 0, 100),
		OPT_NUM("volumeTriangle", Nes().ChannelVolumes[2], uint32_t, 0, 100),
		OPT_NUM("volumeNoise", Nes().ChannelVolumes[3], uint32_t, 0, 100),
		OPT_NUM("volumeDmc", Nes().ChannelVolumes[4], uint32_t, 0, 100),
		OPT_NUM("volumeFds", Nes().ChannelVolumes[5], uint32_t, 0, 100),
		OPT_NUM("volumeMmc5", Nes().ChannelVolumes[6], uint32_t, 0, 100),
		OPT_NUM("volumeVrc6", Nes().ChannelVolumes[7], uint32_t, 0, 100),
		OPT_NUM("volumeVrc7", Nes().ChannelVolumes[8], uint32_t, 0, 100),
		OPT_NUM("volumeNamco163", Nes().ChannelVolumes[9], uint32_t, 0, 100),
		OPT_NUM("volumeSunsoft5b", Nes().ChannelVolumes[10], uint32_t, 0, 100),
		OPT_NUM("volumeEpsm", Nes().EpsmVolume, uint32_t, 0, 100),
		OPT_PAN("panningSquare1", Nes().ChannelPanning[0]),
		OPT_PAN("panningSquare2", Nes().ChannelPanning[1]),
		OPT_PAN("panningTriangle", Nes().ChannelPanning[2]),
		OPT_PAN("panningNoise", Nes().ChannelPanning[3]),
		OPT_PAN("panningDmc", Nes().ChannelPanning[4]),
		OPT_PAN("panningFds", Nes().ChannelPanning[5]),
		OPT_PAN("panningMmc5", Nes().ChannelPanning[6]),
		OPT_PAN("panningVrc6", Nes().ChannelPanning[7]),
		OPT_PAN("panningVrc7", Nes().ChannelPanning[8]),
		OPT_PAN("panningNamco163", Nes().ChannelPanning[9]),
		OPT_PAN("panningSunsoft5b", Nes().ChannelPanning[10]),
		OPT_BOOL("disableNoiseModeFlag", Nes().DisableNoiseModeFlag),
		OPT_BOOL("reduceDmcPopping", Nes().ReduceDmcPopping),
		OPT_BOOL("silenceTriangleHighFreq", Nes().SilenceTriangleHighFreq),
		OPT_BOOL("swapDutyCycles", Nes().SwapDutyCycles),
		OPT_BOOL("reverseDpcmBitOrder", Nes().ReverseDpcmBitOrder),
		OPT_ENUM("stereoFilter", Nes().StereoFilter, StereoFilterType, StereoFilterType::CombFilter),
		OPT_NUM("stereoDelay", Nes().StereoDelay, int32_t, 0, 100),
		OPT_NUM("stereoPanningAngle", Nes().StereoPanningAngle, int32_t, -180, 180),
		OPT_NUM("stereoCombFilterDelay", Nes().StereoCombFilterDelay, int32_t, 1, 100),
		OPT_NUM("stereoCombFilterStrength", Nes().StereoCombFilterStrength, int32_t, 1, 200),
		OPT_BOOL("reverbEnabled", Audio().ReverbEnabled),
		OPT_NUM("reverbStrength", Audio().ReverbStrength, uint32_t, 1, 10),
		OPT_NUM("reverbDelay", Audio().ReverbDelay, uint32_t, 1, 30),
		OPT_BOOL("crossFeedEnabled", Audio().CrossFeedEnabled),
		OPT_NUM("crossFeedRatio", Audio().CrossFeedRatio, uint32_t, 0, 100),
	};
	// clang-format on

	const Option* FindOption(const char* name)
	{
		if(_emu && name) {
			for(const Option& option : _options) {
				if(strcmp(option.Name, name) == 0) {
					return &option;
				}
			}
		}
		return nullptr;
	}

	//--- Helpers -----------------------------------------------------------------------------

	string JsonString(const string& value)
	{
		string out = "\"";
		for(unsigned char c : value) {
			switch(c) {
				case '"': out += "\\\""; break;
				case '\\': out += "\\\\"; break;
				case '\n': out += "\\n"; break;
				case '\r': out += "\\r"; break;
				case '\t': out += "\\t"; break;
				default:
					if(c < 0x20) {
						out += "\\u00" + HexUtilities::ToHex((uint8_t)c);
					} else {
						out += (char)c;
					}
					break;
			}
		}
		return out + "\"";
	}

	string JsonNumber(double value)
	{
		if(!std::isfinite(value)) {
			return "0";
		}
		std::ostringstream out;
		out << std::setprecision(15) << value;
		return out.str();
	}

	//Converts a path given by the host to a path inside the home folder
	bool GetHomePath(const char* path, string& out)
	{
		if(!_emu || !path) {
			return false;
		}

		string relPath = path;
		std::replace(relPath.begin(), relPath.end(), '\\', '/');
		while(!relPath.empty() && relPath[0] == '/') {
			relPath.erase(0, 1);
		}

		//Don't allow paths to go outside the home folder
		if(relPath == ".." || relPath.rfind("../", 0) == 0 || relPath.find("/../") != string::npos || (relPath.size() >= 3 && relPath.compare(relPath.size() - 3, 3, "/..") == 0)) {
			return false;
		}

		out = relPath.empty() ? string(HomeFolder) : (string(HomeFolder) + "/" + relPath);
		return true;
	}

	bool WriteFile(const string& path, const uint8_t* data, uint32_t size)
	{
		std::error_code errorCode;
		fs::create_directories(fs::u8path(path).parent_path(), errorCode);

		ofstream out(path, ios::binary);
		if(!out) {
			return false;
		}
		if(size > 0) {
			out.write((const char*)data, size);
		}
		return out.good();
	}

	string GetFileNameOnly(const char* fileName, const char* defaultName)
	{
		string name = fileName ? fileName : "";
		std::replace(name.begin(), name.end(), '\\', '/');
		size_t pos = name.find_last_of('/');
		if(pos != string::npos) {
			name = name.substr(pos + 1);
		}
		return name.empty() ? defaultName : name;
	}

	const char* GetRegionName(ConsoleRegion region)
	{
		switch(region) {
			case ConsoleRegion::Pal: return "PAL";
			case ConsoleRegion::Dendy: return "Dendy";
			default: return "NTSC";
		}
	}

	template<typename T>
	string EnumName(T value)
	{
		return string(magic_enum::enum_name(value));
	}

	const char* ReturnText(string text)
	{
		_text = std::move(text);
		return _text.c_str();
	}

	void SetControllerKey(uint16_t keyCode, bool pressed)
	{
		_keyManager.SetKeyState(keyCode, pressed);
	}
}

extern "C"
{
	MESEN_API int mesen_init()
	{
		if(_emu) {
			return 1;
		}

		FolderUtilities::SetHomeFolder(HomeFolder);

		//Must be done before creating the emulator: only the first message manager to register is used,
		//and the emulator registers its on-screen display (which isn't used here) when it is created.
		MessageManager::SetOptions(true, false);
		MessageManager::RegisterMessageManager(&_messageManager);

		_emu.reset(new Emulator());

		//Shortcut keys are not used (the host calls the API instead)
		_emu->Initialize(false);

		ApplyDefaultSettings();

		KeyManager::SetSettings(_emu->GetSettings());
		KeyManager::RegisterKeyManager(&_keyManager);
		KeyManager::SetMousePosition(_emu.get(), -1, -1);

		_listener.reset(new WasmNotificationListener());
		_emu->GetNotificationManager()->RegisterNotificationListener(_listener);

		_emu->SetAudioVideoInitCallback(
			[]() -> IAudioDevice* { return _audio = new WasmAudioDevice(_emu.get()); },
			[]() -> IRenderingDevice* { return _renderer = new WasmRenderer(_emu.get()); });

		return 1;
	}

	MESEN_API void mesen_release()
	{
		if(!_emu) {
			return;
		}

		_emu->Stop(false);
		_emu->Release();

		KeyManager::RegisterKeyManager(nullptr);
		MessageManager::UnregisterMessageManager(&_messageManager);

		_renderer = nullptr;
		_audio = nullptr;
		_listener.reset();
		_emu.reset();
		_cheats.clear();
	}

	MESEN_API const char* mesen_get_version()
	{
		return _emu ? ReturnText(_emu->GetSettings()->GetVersionString()) : "";
	}

	//--- Files -------------------------------------------------------------------------------

	MESEN_API int mesen_write_file(const char* path, const uint8_t* data, uint32_t size)
	{
		string fullPath;
		if(!GetHomePath(path, fullPath) || (size > 0 && !data)) {
			return 0;
		}
		return WriteFile(fullPath, data, size) ? 1 : 0;
	}

	MESEN_API int32_t mesen_read_file(const char* path)
	{
		_result.clear();

		string fullPath;
		std::error_code errorCode;
		if(!GetHomePath(path, fullPath) || !fs::is_regular_file(fs::u8path(fullPath), errorCode)) {
			return -1;
		}

		ifstream in(fullPath, ios::binary);
		if(!in) {
			return -1;
		}

		in.seekg(0, ios::end);
		std::streamoff size = in.tellg();
		in.seekg(0, ios::beg);
		if(size > 0) {
			_result.resize((size_t)size);
			in.read((char*)_result.data(), size);
		}
		return (int32_t)_result.size();
	}

	MESEN_API int mesen_delete_file(const char* path)
	{
		string fullPath;
		std::error_code errorCode;
		if(!GetHomePath(path, fullPath) || fullPath == HomeFolder) {
			return 0;
		}
		return fs::remove_all(fs::u8path(fullPath), errorCode) > 0 && !errorCode ? 1 : 0;
	}

	MESEN_API int32_t mesen_list_files(const char* folder)
	{
		_result.clear();

		string fullPath;
		std::error_code errorCode;
		if(!GetHomePath(folder, fullPath) || !fs::is_directory(fs::u8path(fullPath), errorCode)) {
			return 0;
		}

		int32_t count = 0;
		string list;
		size_t prefixLength = strlen(HomeFolder) + 1;
		for(fs::recursive_directory_iterator i(fs::u8path(fullPath), errorCode), end; !errorCode && i != end; i.increment(errorCode)) {
			if(i->is_regular_file(errorCode)) {
				if(count > 0) {
					list += "\n";
				}
				list += i->path().u8string().substr(prefixLength);
				count++;
			}
		}

		_result.assign(list.begin(), list.end());
		return count;
	}

	MESEN_API const uint8_t* mesen_get_result()
	{
		return _result.data();
	}

	MESEN_API uint32_t mesen_get_result_size()
	{
		return (uint32_t)_result.size();
	}

	//--- Game --------------------------------------------------------------------------------

	MESEN_API int mesen_load_rom(const uint8_t* data, uint32_t size, const char* fileName, const uint8_t* patchData, uint32_t patchSize)
	{
		if(!_emu || !data || size == 0) {
			return 0;
		}

		_listener->MissingFirmware.clear();
		_listener->MissingFirmwareSize = 0;

		//The game is kept as a file because the core needs to be able to reload it (e.g. on power cycle)
		//Only the files of the current game are kept.
		string romFolder = string(HomeFolder) + "/Roms";
		std::error_code errorCode;
		if(_emu->IsRunning()) {
			_emu->Stop(true);
		}
		fs::remove_all(fs::u8path(romFolder), errorCode);

		string romPath = romFolder + "/" + GetFileNameOnly(fileName, "game.nes");
		if(!WriteFile(romPath, data, size)) {
			return 0;
		}

		string patchPath;
		if(patchData && patchSize > 0) {
			patchPath = romPath + ".patch";
			if(!WriteFile(patchPath, patchData, patchSize)) {
				return 0;
			}
		}

		//For archives, load the first NES game found in the archive
		unique_ptr<ArchiveReader> reader = ArchiveReader::GetReader(romPath);
		if(reader) {
			vector<string> files;
			for(string& file : reader->GetFileList()) {
				vector<string> extensions = NesConsole::GetSupportedExtensions();
				if(std::find(extensions.begin(), extensions.end(), FolderUtilities::GetExtension(file)) != extensions.end()) {
					files.push_back(file);
				}
			}
			reader.reset();

			if(files.empty()) {
				MessageManager::DisplayMessage("Error", "CouldNotLoadFile", GetFileNameOnly(fileName, "game.nes"));
				return 0;
			}
			romPath += "\x1" + files[0];
		}

		_cheats.clear();
		_keyManager.ResetKeyState();
		if(!_emu->LoadRom((VirtualFile)romPath, patchPath.empty() ? VirtualFile() : (VirtualFile)patchPath)) {
			return 0;
		}

		if(!_listener->MissingFirmware.empty()) {
			//The core starts the game even when its firmware is missing (it can't run without it): report this as an error instead
			_emu->Stop(false, true, false);
			return 0;
		}
		return 1;
	}

	MESEN_API void mesen_stop()
	{
		if(_emu) {
			_emu->Stop(true);
		}
	}

	MESEN_API int mesen_is_running()
	{
		return _emu && _emu->IsRunning() ? 1 : 0;
	}

	MESEN_API const char* mesen_get_missing_firmware()
	{
		return _listener ? ReturnText(_listener->MissingFirmware) : "";
	}

	MESEN_API uint32_t mesen_get_missing_firmware_size()
	{
		return _listener ? _listener->MissingFirmwareSize : 0;
	}

	MESEN_API const char* mesen_get_rom_info()
	{
		shared_ptr<IConsole> console = _emu ? _emu->GetConsole() : nullptr;
		NesConsole* nes = dynamic_cast<NesConsole*>(console.get());
		if(!nes) {
			return "{}";
		}

		NesRomInfo info = nes->GetMapper()->GetRomInfo();
		NesConfig& cfg = Nes();
		RomFormat format = _emu->GetRomInfo().Format;
		Fds* fds = dynamic_cast<Fds*>(nes->GetMapper());

		string json = "{";
		json += "\"name\":" + JsonString(_emu->GetRomInfo().RomFile.GetFileName());
		json += ",\"format\":" + JsonString(EnumName(format));
		json += ",\"system\":" + JsonString(EnumName(info.System));
		json += ",\"region\":" + JsonString(GetRegionName(_emu->GetRegion()));
		json += ",\"fps\":" + JsonNumber(_emu->GetFps());
		json += ",\"mapper\":" + std::to_string(info.MapperID);
		json += ",\"subMapper\":" + std::to_string(info.SubMapperID);
		json += ",\"crc32\":" + JsonString(HexUtilities::ToHex(_emu->GetCrc32()));
		json += ",\"sha1\":" + JsonString(_emu->GetHash(HashType::Sha1));
		json += ",\"hasBattery\":" + string(_emu->GetBatteryManager()->HasBattery() ? "true" : "false");
		json += ",\"inDatabase\":" + string(info.IsInDatabase ? "true" : "false");
		json += ",\"isMusicFile\":" + string(_emu->GetAudioPlayerHud() ? "true" : "false");
		json += ",\"fdsSideCount\":" + std::to_string(fds ? fds->GetSideCount() : 0);
		json += ",\"port1\":" + JsonString(EnumName(cfg.Port1.Type));
		json += ",\"port2\":" + JsonString(EnumName(cfg.Port2.Type));
		json += ",\"expansionPort\":" + JsonString(EnumName(cfg.ExpPort.Type));
		json += "}";
		return ReturnText(json);
	}

	MESEN_API void mesen_reset()
	{
		if(_emu && _emu->IsRunning()) {
			_emu->GetSystemActionManager()->Reset();
		}
	}

	MESEN_API void mesen_power_cycle()
	{
		if(_emu && _emu->IsRunning()) {
			_emu->GetSystemActionManager()->PowerCycle();
		}
	}

	MESEN_API void mesen_save_battery()
	{
		shared_ptr<IConsole> console = _emu ? _emu->GetConsole() : nullptr;
		if(console) {
			console->SaveBattery();
			if(console->GetControlManager()) {
				console->GetControlManager()->SaveBattery();
			}
		}
	}

	//--- Emulation ---------------------------------------------------------------------------

	MESEN_API int mesen_run_frame()
	{
		if(!_emu) {
			return 0;
		}

		_audio->Clear();

		try {
			if(!_emu->RunFrame()) {
				return 0;
			}

			//When rewinding starts or stops, the core runs up to a couple of seconds worth of frames at maximum
			//speed, without any video/audio output, to rebuild its history. Run these right away.
			EmuSettings* settings = _emu->GetSettings();
			RewindManager* rewindManager = _emu->GetRewindManager();
			for(int i = 0; i < 150 && rewindManager->IsRewinding() && settings->CheckFlag(EmulationFlags::MaximumSpeed); i++) {
				if(!_emu->RunFrame()) {
					break;
				}
			}
			return 1;
		} catch(std::exception& ex) {
			MessageManager::DisplayMessage("Error", "UnexpectedError", ex.what());
			_emu->Stop(false, true, false);
			return 0;
		}
	}

	MESEN_API void mesen_set_paused(int paused)
	{
		if(_emu) {
			if(paused) {
				_emu->Pause();
			} else {
				_emu->Resume();
			}
		}
	}

	MESEN_API int mesen_is_paused()
	{
		return _emu && _emu->IsPaused() ? 1 : 0;
	}

	MESEN_API double mesen_get_fps()
	{
		return _emu ? _emu->GetFps() : 60.0;
	}

	MESEN_API uint32_t mesen_get_frame_count()
	{
		return _emu ? _emu->GetFrameCount() : 0;
	}

	//--- Video -------------------------------------------------------------------------------

	MESEN_API const uint8_t* mesen_get_frame_buffer()
	{
		return _renderer ? _renderer->GetBuffer() : nullptr;
	}

	MESEN_API uint32_t mesen_get_frame_width()
	{
		return _renderer ? _renderer->GetWidth() : 0;
	}

	MESEN_API uint32_t mesen_get_frame_height()
	{
		return _renderer ? _renderer->GetHeight() : 0;
	}

	MESEN_API uint32_t mesen_get_frame_id()
	{
		return _renderer ? _renderer->GetFrameId() : 0;
	}

	MESEN_API double mesen_get_aspect_ratio()
	{
		if(!_emu) {
			return 256.0 / 240.0;
		}
		return _emu->GetSettings()->GetAspectRatio(_emu->GetRegion(), _emu->GetVideoDecoder()->GetBaseFrameInfo(true));
	}

	//--- Audio -------------------------------------------------------------------------------

	MESEN_API const int16_t* mesen_get_audio_buffer()
	{
		return _audio ? _audio->GetBuffer() : nullptr;
	}

	MESEN_API uint32_t mesen_get_audio_sample_count()
	{
		return _audio ? _audio->GetSampleCount() : 0;
	}

	MESEN_API void mesen_set_audio_queue_ms(double queuedMs)
	{
		if(_audio) {
			_audio->SetQueueSize(queuedMs);
		}
	}

	//--- Input -------------------------------------------------------------------------------

	MESEN_API void mesen_set_controller(uint32_t port, uint32_t buttons)
	{
		if(port < ControllerCount) {
			uint16_t firstKey = FirstControllerKey + port * KeysPerController;
			for(uint16_t i = 0; i < ControllerButtonCount; i++) {
				SetControllerKey(firstKey + i, (buttons & (1 << i)) != 0);
			}
		}
	}

	MESEN_API void mesen_set_zapper(double x, double y, int trigger)
	{
		if(_emu) {
			bool offscreen = !(x >= 0 && y >= 0 && x <= 1 && y <= 1);
			KeyManager::SetMousePosition(_emu.get(), offscreen ? -1 : x, offscreen ? -1 : y);
			SetControllerKey(ZapperOffscreenKey, offscreen);
			SetControllerKey(ZapperTriggerKey, trigger != 0);
		}
	}

	MESEN_API int mesen_do_action(int action, uint32_t param)
	{
		if(!_emu || !_emu->IsRunning()) {
			return 0;
		}

		ExecuteShortcutParams params = {};
		ConsoleNotificationType type = ConsoleNotificationType::ExecuteShortcut;
		switch(action) {
			case MESEN_ACTION_FDS_SWITCH_SIDE: params.Shortcut = EmulatorShortcut::FdsSwitchDiskSide; break;
			case MESEN_ACTION_FDS_EJECT: params.Shortcut = EmulatorShortcut::FdsEjectDisk; break;
			case MESEN_ACTION_FDS_INSERT_NEXT_DISK: params.Shortcut = EmulatorShortcut::FdsInsertNextDisk; break;

			case MESEN_ACTION_FDS_INSERT_DISK:
				params.Shortcut = EmulatorShortcut::FdsInsertDiskNumber;
				params.Param = param;
				break;

			case MESEN_ACTION_VS_INSERT_COIN:
				switch(param) {
					case 0: params.Shortcut = EmulatorShortcut::VsInsertCoin1; break;
					case 1: params.Shortcut = EmulatorShortcut::VsInsertCoin2; break;
					case 2: params.Shortcut = EmulatorShortcut::VsInsertCoin3; break;
					case 3: params.Shortcut = EmulatorShortcut::VsInsertCoin4; break;
					default: return 0;
				}
				break;

			case MESEN_ACTION_VS_SERVICE_BUTTON_UP:
				type = ConsoleNotificationType::ReleaseShortcut;
				[[fallthrough]];
			case MESEN_ACTION_VS_SERVICE_BUTTON_DOWN:
				if(param > 1) {
					return 0;
				}
				params.Shortcut = param == 0 ? EmulatorShortcut::VsServiceButton : EmulatorShortcut::VsServiceButton2;
				break;

			default: return 0;
		}

		if(_emu->IsShortcutAllowed(params.Shortcut, params.Param) != ShortcutState::Enabled) {
			return 0;
		}

		_emu->GetNotificationManager()->SendNotification(type, &params);
		return 1;
	}

	MESEN_API int mesen_input_barcode(const char* digits)
	{
		shared_ptr<IConsole> console = _emu ? _emu->GetConsole() : nullptr;
		if(!console || !digits || !console->GetControlManager()->GetControlDevice<IBarcodeReader>()) {
			return 0;
		}

		uint64_t barcode = 0;
		uint32_t digitCount = 0;
		for(const char* c = digits; *c; c++) {
			if(*c < '0' || *c > '9' || digitCount >= 18) {
				return 0;
			}
			barcode = barcode * 10 + (*c - '0');
			digitCount++;
		}

		if(digitCount == 0) {
			return 0;
		}

		_emu->InputBarcode(barcode, digitCount);
		return 1;
	}

	//--- Save states -------------------------------------------------------------------------

	MESEN_API uint32_t mesen_save_state()
	{
		_result.clear();
		if(!_emu || !_emu->IsRunning()) {
			return 0;
		}

		stringstream state;
		{
			auto lock = _emu->AcquireLock();
			_emu->GetSaveStateManager()->SaveState(state);
		}

		string data = state.str();
		_result.assign(data.begin(), data.end());
		return (uint32_t)_result.size();
	}

	MESEN_API int mesen_load_state(const uint8_t* data, uint32_t size)
	{
		if(!_emu || !_emu->IsRunning() || !data || size == 0) {
			return 0;
		}

		stringstream state;
		state.write((const char*)data, size);
		state.seekg(0, ios::beg);

		auto lock = _emu->AcquireLock();
		return _emu->GetSaveStateManager()->LoadState(state) ? 1 : 0;
	}

	//--- Rewind ------------------------------------------------------------------------------

	MESEN_API void mesen_set_rewinding(int rewinding)
	{
		if(_emu && _emu->IsRunning()) {
			if(rewinding) {
				_emu->GetRewindManager()->StartRewinding();
			} else {
				_emu->GetRewindManager()->StopRewinding();
			}
		}
	}

	MESEN_API int mesen_is_rewinding()
	{
		return _emu && _emu->GetRewindManager()->IsRewinding() ? 1 : 0;
	}

	//--- Cheats ------------------------------------------------------------------------------

	MESEN_API int mesen_add_cheat(int type, const char* code)
	{
		if(!_emu || !code || strlen(code) >= sizeof(CheatCode::Code)) {
			return 0;
		}

		CheatCode cheat = {};
		switch(type) {
			case MESEN_CHEAT_GAME_GENIE: cheat.Type = CheatType::NesGameGenie; break;
			case MESEN_CHEAT_PRO_ACTION_ROCKY: cheat.Type = CheatType::NesProActionRocky; break;
			case MESEN_CHEAT_CUSTOM: cheat.Type = CheatType::NesCustom; break;
			default: return 0;
		}
		strcpy(cheat.Code, code);

		InternalCheatCode converted;
		if(!_emu->GetCheatManager()->GetConvertedCheat(cheat, converted)) {
			return 0;
		}

		_cheats.push_back(cheat);
		_emu->GetCheatManager()->SetCheats(_cheats);
		return 1;
	}

	MESEN_API void mesen_clear_cheats()
	{
		if(_emu) {
			_cheats.clear();
			_emu->GetCheatManager()->ClearCheats();
		}
	}

	//--- NSF player --------------------------------------------------------------------------

	MESEN_API const char* mesen_get_audio_track_info()
	{
		if(!_emu || !_emu->GetAudioPlayerHud()) {
			return "{}";
		}

		AudioTrackInfo track = _emu->GetAudioTrackInfo();
		string json = "{";
		json += "\"gameTitle\":" + JsonString(track.GameTitle);
		json += ",\"songTitle\":" + JsonString(track.SongTitle);
		json += ",\"artist\":" + JsonString(track.Artist);
		json += ",\"comment\":" + JsonString(track.Comment);
		json += ",\"position\":" + JsonNumber(track.Position);
		json += ",\"length\":" + JsonNumber(track.Length);
		json += ",\"trackNumber\":" + std::to_string(track.TrackNumber);
		json += ",\"trackCount\":" + std::to_string(track.TrackCount);
		json += "}";
		return ReturnText(json);
	}

	MESEN_API void mesen_select_audio_track(uint32_t track)
	{
		if(_emu && _emu->GetAudioPlayerHud()) {
			AudioPlayerActionParams params = {};
			params.Action = AudioPlayerAction::SelectTrack;
			params.TrackNumber = track;
			_emu->ProcessAudioPlayerAction(params);
		}
	}

	//--- Options -----------------------------------------------------------------------------

	MESEN_API int mesen_set_option(const char* name, double value)
	{
		const Option* option = FindOption(name);
		if(!option) {
			return 0;
		}
		option->Set(value);
		return 1;
	}

	MESEN_API double mesen_get_option(const char* name)
	{
		const Option* option = FindOption(name);
		return option ? option->Get() : std::nan("");
	}

	MESEN_API const char* mesen_list_options()
	{
		if(!_emu) {
			return "{}";
		}

		string json = "{";
		for(const Option& option : _options) {
			if(json.size() > 1) {
				json += ",";
			}
			json += JsonString(option.Name) + ":" + JsonNumber(option.Get());
		}
		json += "}";
		return ReturnText(json);
	}

	MESEN_API int mesen_set_palette(const uint32_t* colors, uint32_t count)
	{
		if(!_emu || !colors || (count != 64 && count != 512)) {
			return 0;
		}

		NesConfig& cfg = Nes();
		for(uint32_t i = 0; i < count; i++) {
			cfg.UserPalette[i] = 0xFF000000 | (colors[i] & 0xFFFFFF);
		}
		cfg.IsFullColorPalette = count == 512;
		return 1;
	}

	//--- Messages ----------------------------------------------------------------------------

	MESEN_API const char* mesen_pop_message()
	{
		string message;
		return _messageManager.Pop(message) ? ReturnText(message) : nullptr;
	}

	MESEN_API const char* mesen_get_log()
	{
		return ReturnText(MessageManager::GetLog());
	}

	//--- Testing -----------------------------------------------------------------------------

	MESEN_API int mesen_run_recorded_test(const char* path)
	{
		string fullPath;
		if(!GetHomePath(path, fullPath)) {
			return 0;
		}

		//Same as what the desktop version does to run these tests: use a separate instance with default settings
		unique_ptr<Emulator> emu(new Emulator());
		emu->Initialize(false);
		emu->GetSettings()->SetFlag(EmulationFlags::TestMode);

		shared_ptr<RecordedRomTest> romTest(new RecordedRomTest(emu.get(), true));
		RomTestResult result = romTest->Run(fullPath);
		emu->Release();

		if(result.ErrorCode < 0) {
			return 0;
		}

		switch(result.State) {
			case RomTestState::Passed: return 1;
			case RomTestState::PassedWithWarnings: return 2;
			default: return 0;
		}
	}
}
