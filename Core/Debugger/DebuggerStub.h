#pragma once
#include "pch.h"
#include "Debugger/DebugUtilities.h"
#include "Debugger/DebugTypes.h"
#include "Debugger/DebuggerFeatures.h"
#include "Shared/SettingTypes.h"

//Stand-in for the Debugger class, used by builds that define MESEN_NO_DEBUGGER (e.g. the WebAssembly build).
//No instance is ever created (see Emulator::ResetDebugger), so every method is an empty inline function.
//This lets the code that calls into the debugger compile unchanged, and lets the compiler remove
//the debugger hooks from the emulation cores entirely.

class IConsole;
class Emulator;
class BaseEventManager;
enum class EventType;

class Debugger
{
public:
	Debugger(Emulator* emu, IConsole* console) {}
	void Release() {}

	template<CpuType type> void ProcessInstruction() {}
	template<CpuType type, uint8_t accessWidth = 1, MemoryAccessFlags flags = MemoryAccessFlags::None, typename T> void ProcessMemoryRead(uint32_t addr, T& value, MemoryOperationType opType) {}
	template<CpuType type, uint8_t accessWidth = 1, MemoryAccessFlags flags = MemoryAccessFlags::None, typename T> bool ProcessMemoryWrite(uint32_t addr, T& value, MemoryOperationType opType) { return true; }
	template<CpuType cpuType, MemoryType memType, MemoryOperationType opType, typename T> void ProcessMemoryAccess(uint32_t addr, T& value) {}
	template<CpuType type> void ProcessIdleCycle() {}
	template<CpuType type> void ProcessHaltedCpu() {}
	template<CpuType type, typename T> void ProcessPpuRead(uint16_t addr, T& value, MemoryType memoryType, MemoryOperationType opType) {}
	template<CpuType type, typename T> void ProcessPpuWrite(uint16_t addr, T& value, MemoryType memoryType) {}
	template<CpuType type> void ProcessPpuCycle() {}
	template<CpuType type> void ProcessInterrupt(uint32_t originalPc, uint32_t currentPc, bool forNmi) {}

	void ProcessEvent(EventType type, std::optional<CpuType> cpuType) {}
	void ProcessConfigChange() {}

	void Run() {}
	void PauseOnNextFrame() {}
	void Step(CpuType cpuType, int32_t stepCount, StepType type, BreakSource source = BreakSource::Unspecified) {}
	bool IsPaused() { return false; }
	bool IsExecutionStopped() { return true; }

	bool HasBreakRequest() { return false; }
	void BreakRequest(bool release) {}
	void ResetSuspendCounter() {}
	void SuspendDebugger(bool release) {}
	void BreakImmediately(CpuType sourceCpu, BreakSource source) {}

	DebuggerFeatures GetDebuggerFeatures(CpuType cpuType) { return {}; }
	CpuType GetMainCpuType() { return {}; }
	Emulator* GetEmulator() { return nullptr; }
	BaseEventManager* GetEventManager(CpuType cpuType) { return nullptr; }

	void Log(string message) {}
};
